/**
 * Appearance, visual Light/Dark palette grids (8 built-ins + custom themes), and Pig JSON theme
 * import/export/delete management.
 */
import { useMemo, useState } from 'react'
import { Check, ChevronDown, Download, FileUp, Sparkles, Trash2, Upload } from 'lucide-react'
import { toast } from 'sonner'
import type { MessageKey } from '../../../../shared/i18n'
import {
  BUILT_IN_THEMES,
  createStarterThemeTemplate,
  customThemeToDocument,
  parsePigThemeJson,
  type BuiltInPaletteId,
  type CustomThemeRecord,
  type PaletteId,
  type ThemeMode,
  type ThemePreviewColors
} from '../../../../shared/themes'
import { api } from '../../ipc/api'
import { useT } from '../../hooks/useT'
import { failureMessage } from '../../lib/ipc-error'
import { buildBuiltInThemeDocument } from '../../lib/theme'
import { cn } from '../../lib/utils'
import { useSettingsStore } from '../../stores/settings'
import { Alert, AlertDescription } from '../ui/alert'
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
import { Badge } from '../ui/badge'
import { Button } from '../ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '../ui/dialog'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '../ui/dropdown-menu'
import { Textarea } from '../ui/textarea'
import { ToggleGroup, ToggleGroupItem } from '../ui/toggle-group'
import { Tooltip, TooltipContent, TooltipTrigger } from '../ui/tooltip'
import { SettingsCard, SettingsRow } from './SettingsFields'

const APPEARANCES = ['system', 'light', 'dark'] as const

const APPEARANCE_KEYS: Record<(typeof APPEARANCES)[number], MessageKey> = {
  system: 'settings.appearanceSystem',
  light: 'settings.appearanceLight',
  dark: 'settings.appearanceDark'
}

interface PaletteCardOption {
  id: PaletteId
  label: string
  preview: ThemePreviewColors
  custom: boolean
}

function ThemeMiniPreview({ preview, compact = false }: { preview: ThemePreviewColors; compact?: boolean }) {
  return (
    <div
      aria-hidden="true"
      className={cn(
        'flex w-full overflow-hidden rounded-lg border',
        compact ? 'h-10' : 'h-16'
      )}
      style={{ backgroundColor: preview.background, borderColor: preview.border }}
    >
      <div
        className="flex w-1/4 shrink-0 flex-col gap-1 border-r p-1.5"
        style={{ backgroundColor: preview.sidebar, borderColor: preview.border }}
      >
        <div className="flex items-center gap-0.5">
          <span className="size-1.5 rounded-full" style={{ backgroundColor: preview.primary }} />
          <span className="h-1 flex-1 rounded-full opacity-45" style={{ backgroundColor: preview.mutedForeground }} />
        </div>
        <span className="h-1 w-4/5 rounded-full opacity-35" style={{ backgroundColor: preview.mutedForeground }} />
        {!compact ? (
          <span className="mt-auto h-1.5 w-3/4 rounded-sm" style={{ backgroundColor: preview.accent }} />
        ) : null}
      </div>
      <div className="flex min-w-0 flex-1 p-1.5">
        <div
          className="flex min-w-0 flex-1 flex-col justify-between rounded-md border p-1.5"
          style={{ backgroundColor: preview.card, borderColor: preview.border }}
        >
          <div className="flex items-center justify-between gap-1">
            <span className="h-1.5 w-1/2 rounded-full" style={{ backgroundColor: preview.foreground }} />
            <span className="h-1.5 w-3.5 rounded-full" style={{ backgroundColor: preview.primary }} />
          </div>
          {!compact ? (
            <span className="h-1 w-3/4 rounded-full opacity-70" style={{ backgroundColor: preview.mutedForeground }} />
          ) : null}
          <div className="flex items-center justify-between gap-1">
            <span className="h-2 w-7 rounded-sm" style={{ backgroundColor: preview.accent }} />
            <div className="flex items-center gap-0.5">
              <span className="size-1.5 rounded-full" style={{ backgroundColor: preview.success }} />
              <span className="size-1.5 rounded-full" style={{ backgroundColor: preview.warning }} />
              <span className="size-1.5 rounded-full" style={{ backgroundColor: preview.destructive }} />
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}

function ThemeSwatchGrid({
  mode,
  label,
  selected,
  options,
  onSelect
}: {
  mode: ThemeMode
  label: string
  selected: PaletteId
  options: readonly PaletteCardOption[]
  onSelect: (id: PaletteId) => void
}) {
  const t = useT()
  return (
    <div
      role="radiogroup"
      aria-label={label}
      data-theme-grid={mode}
      className="grid grid-cols-2 gap-2.5 sm:grid-cols-4"
    >
      {options.map((option) => {
        const active = option.id === selected
        return (
          <button
            key={option.id}
            type="button"
            role="radio"
            aria-checked={active}
            data-theme-option={option.id}
            onClick={() => onSelect(option.id)}
            className={cn(
              'group flex flex-col gap-2 rounded-xl border p-2 text-left outline-none transition-[border-color,box-shadow,background-color] duration-150 focus-visible:ring-(length:--focus-ring-width) focus-visible:ring-focus-ring motion-reduce:transition-none',
              active
                ? 'border-primary bg-primary/5 ring-1 ring-primary'
                : 'border-foreground/10 bg-foreground/2 hover:border-foreground/25 hover:bg-foreground/4'
            )}
          >
            <ThemeMiniPreview preview={option.preview} />
            <div className="flex min-w-0 items-center justify-between gap-1 px-0.5">
              <span className="min-w-0 flex-1 truncate text-xs font-medium text-foreground">
                {option.label}
              </span>
              {option.custom && !active ? (
                <Badge variant="secondary" className="h-4 px-1 text-[10px]">
                  {t('settings.themeCustomBadge')}
                </Badge>
              ) : null}
              {active ? (
                <span className="flex size-4 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground">
                  <Check className="size-2.5" aria-hidden="true" />
                </span>
              ) : null}
            </div>
          </button>
        )
      })}
    </div>
  )
}

export function ThemePane() {
  const t = useT()
  const appearance = useSettingsStore((s) => s.appearance)
  const lightTheme = useSettingsStore((s) => s.lightTheme)
  const darkTheme = useSettingsStore((s) => s.darkTheme)
  const customThemes = useSettingsStore((s) => s.customThemes)
  const customThemesError = useSettingsStore((s) => s.customThemesError)
  const setTheme = useSettingsStore((s) => s.setTheme)
  const importCustomTheme = useSettingsStore((s) => s.importCustomTheme)
  const deleteCustomTheme = useSettingsStore((s) => s.deleteCustomTheme)

  const [importOpen, setImportOpen] = useState(false)
  const [importJson, setImportJson] = useState('')
  const [importError, setImportError] = useState<string | null>(null)
  const [importing, setImporting] = useState(false)
  const [pendingDelete, setPendingDelete] = useState<CustomThemeRecord | null>(null)
  const [deleting, setDeleting] = useState(false)

  const lightOptions = useMemo<PaletteCardOption[]>(() => {
    const builtIns: PaletteCardOption[] = BUILT_IN_THEMES.map((item) => ({
      id: item.id,
      label: item.id === 'pig' ? t('settings.themeDefault') : (item.lightName ?? item.name),
      preview: item.light,
      custom: false
    }))
    const customs: PaletteCardOption[] = customThemes
      .filter((item): item is CustomThemeRecord & { light: NonNullable<CustomThemeRecord['light']> } => Boolean(item.light))
      .map((item) => ({
        id: item.id,
        label: item.name,
        preview: item.light.preview,
        custom: true
      }))
    return [...builtIns, ...customs]
  }, [customThemes, t])

  const darkOptions = useMemo<PaletteCardOption[]>(() => {
    const builtIns: PaletteCardOption[] = BUILT_IN_THEMES.map((item) => ({
      id: item.id,
      label: item.id === 'pig' ? t('settings.themeDefault') : (item.darkName ?? item.name),
      preview: item.dark,
      custom: false
    }))
    const customs: PaletteCardOption[] = customThemes
      .filter((item): item is CustomThemeRecord & { dark: NonNullable<CustomThemeRecord['dark']> } => Boolean(item.dark))
      .map((item) => ({
        id: item.id,
        label: item.name,
        preview: item.dark.preview,
        custom: true
      }))
    return [...builtIns, ...customs]
  }, [customThemes, t])

  const parsedDraft = useMemo(() => {
    if (!importJson.trim()) return null
    try {
      return { ok: true as const, parsed: parsePigThemeJson(importJson) }
    } catch (error) {
      return { ok: false as const, error: failureMessage(error) }
    }
  }, [importJson])

  const existingMatch = useMemo(() => {
    if (!parsedDraft?.ok) return null
    return customThemes.find((item) => item.id === parsedDraft.parsed.id) ?? null
  }, [parsedDraft, customThemes])

  const openImportDialog = () => {
    setImportError(null)
    setImportOpen(true)
  }

  const handlePickFile = async () => {
    setImportError(null)
    try {
      const picked = await api.pickThemeFile()
      if (picked) setImportJson(picked.content)
    } catch (error) {
      setImportError(failureMessage(error))
    }
  }

  const handleConfirmImport = async () => {
    if (!parsedDraft?.ok || importing) return
    setImporting(true)
    setImportError(null)
    try {
      const result = await importCustomTheme(importJson, { replace: Boolean(existingMatch) })
      toast.success(
        result.replaced
          ? t('settings.themeReplaced', { name: result.theme.name })
          : t('settings.themeImported', { name: result.theme.name })
      )
      setImportJson('')
      setImportOpen(false)
    } catch (error) {
      setImportError(failureMessage(error))
    } finally {
      setImporting(false)
    }
  }

  const handleExportStarter = async () => {
    try {
      const doc = createStarterThemeTemplate()
      const saved = await api.exportThemeFile('pig-theme-template.json', JSON.stringify(doc, null, 2))
      if (saved) toast.success(t('settings.themeExported', { path: saved.path }))
    } catch (error) {
      toast.error(failureMessage(error))
    }
  }

  const handleExportBuiltIn = async (id: BuiltInPaletteId) => {
    try {
      const doc = buildBuiltInThemeDocument(id)
      const saved = await api.exportThemeFile(`pig-theme-${id}.json`, JSON.stringify(doc, null, 2))
      if (saved) toast.success(t('settings.themeExported', { path: saved.path }))
    } catch (error) {
      toast.error(failureMessage(error))
    }
  }

  const handleExportCustom = async (theme: CustomThemeRecord) => {
    try {
      const doc = customThemeToDocument(theme)
      const slug = theme.id.slice(7)
      const saved = await api.exportThemeFile(`pig-theme-${slug}.json`, JSON.stringify(doc, null, 2))
      if (saved) toast.success(t('settings.themeExported', { path: saved.path }))
    } catch (error) {
      toast.error(failureMessage(error))
    }
  }

  const handleConfirmDelete = async () => {
    if (!pendingDelete || deleting) return
    const target = pendingDelete
    setDeleting(true)
    try {
      await deleteCustomTheme(target.id)
      toast.success(t('settings.themeDeleted', { name: target.name }))
      setPendingDelete(null)
    } catch (error) {
      toast.error(failureMessage(error))
    } finally {
      setDeleting(false)
    }
  }

  return (
    <div className="flex flex-col gap-8">
      <div>
        <p className="mb-2 text-xs font-medium tracking-wide text-muted-foreground uppercase">
          {t('settings.appearance')}
        </p>
        <SettingsCard>
          <SettingsRow
            title={t('settings.appearance')}
            description={t('settings.appearanceDescription')}
          >
            <ToggleGroup
              type="single"
              variant="outline"
              spacing={0.5}
              size="xs"
              aria-label={t('settings.appearance')}
              value={appearance}
              onValueChange={(next) => { if (next) void setTheme({ appearance: next as (typeof APPEARANCES)[number] }) }}
            >
              {APPEARANCES.map((item) => (
                <ToggleGroupItem key={item} value={item}>{t(APPEARANCE_KEYS[item])}</ToggleGroupItem>
              ))}
            </ToggleGroup>
          </SettingsRow>
        </SettingsCard>
      </div>

      <div className="flex flex-col gap-2.5">
        <div>
          <p className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
            {t('settings.themeLight')}
          </p>
          <p className="text-xs text-muted-foreground">{t('settings.themeLightDescription')}</p>
        </div>
        <ThemeSwatchGrid
          mode="light"
          label={t('settings.themeLight')}
          selected={lightTheme}
          options={lightOptions}
          onSelect={(id) => void setTheme({ lightTheme: id })}
        />
      </div>

      <div className="flex flex-col gap-2.5">
        <div>
          <p className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
            {t('settings.themeDark')}
          </p>
          <p className="text-xs text-muted-foreground">{t('settings.themeDarkDescription')}</p>
        </div>
        <ThemeSwatchGrid
          mode="dark"
          label={t('settings.themeDark')}
          selected={darkTheme}
          options={darkOptions}
          onSelect={(id) => void setTheme({ darkTheme: id })}
        />
      </div>

      <div className="flex flex-col gap-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <p className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
              {t('settings.themeCustomSection')}
            </p>
            <p className="text-xs text-muted-foreground">{t('settings.themeCustomDescription')}</p>
          </div>
          <div className="flex items-center gap-2">
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button type="button" variant="outline" size="xs">
                  <Download data-icon="inline-start" />
                  {t('settings.themeExportTemplate')}
                  <ChevronDown data-icon="inline-end" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-52">
                <DropdownMenuGroup>
                  <DropdownMenuItem onSelect={() => void handleExportStarter()}>
                    <Sparkles />
                    {t('settings.themeStarterTemplate')}
                  </DropdownMenuItem>
                </DropdownMenuGroup>
                <DropdownMenuSeparator />
                <DropdownMenuGroup>
                  <DropdownMenuLabel>{t('settings.themeBuiltInTemplates')}</DropdownMenuLabel>
                  {BUILT_IN_THEMES.map((item) => (
                    <DropdownMenuItem key={item.id} onSelect={() => void handleExportBuiltIn(item.id)}>
                      <span
                        aria-hidden="true"
                        className="size-2.5 shrink-0 rounded-full border"
                        style={{ backgroundColor: item.dark.primary, borderColor: item.dark.border }}
                      />
                      {item.id === 'pig' ? t('settings.themeDefault') : item.name}
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuGroup>
              </DropdownMenuContent>
            </DropdownMenu>
            <Button type="button" size="xs" onClick={openImportDialog}>
              <Upload data-icon="inline-start" />
              {t('settings.themeImport')}
            </Button>
          </div>
        </div>

        {customThemesError ? (
          <Alert variant="destructive">
            <AlertDescription>
              {t('settings.themeCustomReadFailed', { message: customThemesError })}
            </AlertDescription>
          </Alert>
        ) : null}

        <SettingsCard>
          {customThemes.length === 0 ? (
            <div className="px-4 py-5 text-xs text-muted-foreground">
              {t('settings.themeCustomEmpty')}
            </div>
          ) : (
            customThemes.map((theme) => (
              <div key={theme.id} className="flex items-center gap-4 px-4 py-3">
                <div className="flex shrink-0 items-center gap-1">
                  {theme.light ? (
                    <div className="w-16">
                      <ThemeMiniPreview preview={theme.light.preview} compact />
                    </div>
                  ) : null}
                  {theme.dark ? (
                    <div className="w-16">
                      <ThemeMiniPreview preview={theme.dark.preview} compact />
                    </div>
                  ) : null}
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="truncate text-sm font-medium">{theme.name}</span>
                    {theme.light ? (
                      <Badge variant="secondary">{t('settings.appearanceLight')}</Badge>
                    ) : null}
                    {theme.dark ? (
                      <Badge variant="secondary">{t('settings.appearanceDark')}</Badge>
                    ) : null}
                  </div>
                  <p className="truncate text-xs text-muted-foreground">
                    {[theme.description, theme.author, theme.id].filter(Boolean).join(' · ')}
                  </p>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-xs"
                        aria-label={`${t('settings.themeExportJson')} (${theme.name})`}
                        onClick={() => void handleExportCustom(theme)}
                      >
                        <Download />
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent>{t('settings.themeExportJson')}</TooltipContent>
                  </Tooltip>
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-xs"
                        aria-label={`${t('settings.themeDelete')} (${theme.name})`}
                        onClick={() => setPendingDelete(theme)}
                        className="text-muted-foreground hover:text-destructive"
                      >
                        <Trash2 />
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent>{t('settings.themeDelete')}</TooltipContent>
                  </Tooltip>
                </div>
              </div>
            ))
          )}
        </SettingsCard>
      </div>

      <Dialog open={importOpen} onOpenChange={(open) => { if (!importing) setImportOpen(open) }}>
        <DialogContent className="max-w-xl">
          <DialogHeader>
            <DialogTitle>{t('settings.themeImportTitle')}</DialogTitle>
            <DialogDescription>{t('settings.themeImportDescription')}</DialogDescription>
          </DialogHeader>

          <div className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <Button type="button" variant="outline" size="xs" onClick={() => void handlePickFile()}>
                <FileUp data-icon="inline-start" />
                {t('settings.themePickFile')}
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="xs"
                onClick={() => {
                  setImportError(null)
                  setImportJson(JSON.stringify(createStarterThemeTemplate(), null, 2))
                }}
              >
                <Sparkles data-icon="inline-start" />
                {t('settings.themeFillStarter')}
              </Button>
            </div>

            <Textarea
              value={importJson}
              onChange={(e) => {
                setImportError(null)
                setImportJson(e.currentTarget.value)
              }}
              placeholder={t('settings.themeJsonPlaceholder')}
              aria-label={t('settings.themeImportTitle')}
              rows={10}
              spellCheck={false}
              className="max-h-64 font-mono text-xs"
            />

            {importError || (parsedDraft && !parsedDraft.ok) ? (
              <Alert variant="destructive">
                <AlertDescription>{importError ?? (!parsedDraft?.ok ? parsedDraft?.error : '')}</AlertDescription>
              </Alert>
            ) : null}

            {parsedDraft?.ok ? (
              <div className="flex flex-col gap-2 rounded-xl border border-foreground/10 p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-sm font-medium">{parsedDraft.parsed.name}</span>
                    <span className="font-mono text-[11px] text-muted-foreground">{parsedDraft.parsed.id}</span>
                  </div>
                  <div className="flex items-center gap-1">
                    {parsedDraft.parsed.light ? <Badge variant="secondary">{t('settings.appearanceLight')}</Badge> : null}
                    {parsedDraft.parsed.dark ? <Badge variant="secondary">{t('settings.appearanceDark')}</Badge> : null}
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  {parsedDraft.parsed.light ? (
                    <ThemeMiniPreview preview={parsedDraft.parsed.light.preview} />
                  ) : null}
                  {parsedDraft.parsed.dark ? (
                    <ThemeMiniPreview preview={parsedDraft.parsed.dark.preview} />
                  ) : null}
                </div>
                {existingMatch ? (
                  <p className="text-xs text-warning">
                    {t('settings.themeImportReplaceNotice', { name: existingMatch.name, id: existingMatch.id })}
                  </p>
                ) : null}
                {parsedDraft.parsed.warnings.length > 0 ? (
                  <p className="text-xs text-warning">
                    {t('settings.themeImportContrastWarning', {
                      pairs: parsedDraft.parsed.warnings.map((w) => `${w.mode} ${w.pair} (${w.ratio}:1)`).join(', ')
                    })}
                  </p>
                ) : null}
              </div>
            ) : null}
          </div>

          <DialogFooter>
            <Button
              type="button"
              variant="ghost"
              disabled={importing}
              onClick={() => setImportOpen(false)}
            >
              {t('common.cancel')}
            </Button>
            <Button
              type="button"
              disabled={!parsedDraft?.ok || importing}
              onClick={() => void handleConfirmImport()}
            >
              {existingMatch ? t('settings.themeImportReplaceConfirm') : t('settings.themeImportConfirm')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog open={Boolean(pendingDelete)} onOpenChange={(open) => { if (!open && !deleting) setPendingDelete(null) }}>
        <AlertDialogContent size="sm">
          <AlertDialogHeader>
            <AlertDialogTitle>
              {pendingDelete ? t('settings.themeDeleteTitle', { name: pendingDelete.name }) : ''}
            </AlertDialogTitle>
            <AlertDialogDescription>{t('settings.themeDeleteDescription')}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleting}>{t('common.cancel')}</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={deleting}
              onClick={(event) => {
                event.preventDefault()
                void handleConfirmDelete()
              }}
            >
              {t('common.delete')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
