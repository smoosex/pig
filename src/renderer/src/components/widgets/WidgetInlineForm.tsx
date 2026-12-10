/**
 * Non-blocking inline form rendered inside a inline widget conversation card.
 * Keeps user edits local until submitted as the next conversation message or inserted into the composer.
 */
import { useId, useState, type FormEvent, type ReactNode } from 'react'
import { Check, CornerDownLeft, Send } from 'lucide-react'
import { toast } from 'sonner'
import {
  WIDGET_DEFAULT_COLOR, WIDGET_HEX_COLOR_RE, formatWidgetFormMessage, initialFormValues, validateFormSubmission,
  type WidgetChoiceOption, type WidgetField, type WidgetFieldValue, type WidgetSurface
} from '../../../../shared/widgets'
import { useT } from '../../hooks/useT'
import { failureMessage } from '../../lib/ipc-error'
import { cn } from '../../lib/utils'
import { fillWidgetPromptDraft, sendWidgetReply } from '../../stores/widgets'
import { Badge } from '../ui/badge'
import { Button } from '../ui/button'
import { Checkbox } from '../ui/checkbox'
import { Field, FieldDescription, FieldLabel } from '../ui/field'
import { Input } from '../ui/input'
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '../ui/select'
import { Slider } from '../ui/slider'
import { Switch } from '../ui/switch'
import { Textarea } from '../ui/textarea'

const choiceCardClass = (active: boolean) => cn(
  'flex items-start gap-2.5 rounded-xl border px-3 py-2 text-left transition-colors motion-reduce:transition-none',
  active ? 'border-primary/65 bg-primary/12 text-foreground shadow-2xs solid:bg-primary/10 solid:shadow-none'
    : 'border-glass-card-border bg-glass-button-background/50 text-foreground hover:bg-glass-button-hover-background/70 solid:border-border solid:bg-background/60 solid:hover:bg-accent/60'
)
const choiceGridClass = (options: readonly WidgetChoiceOption[]) =>
  options.length === 3 && options.every((o) => !o.description && !o.badge && o.label.length <= 12) ? 'grid grid-cols-1 gap-1.5 sm:grid-cols-3' : 'grid grid-cols-1 gap-1.5 sm:grid-cols-2'

function FieldShell({ label, description, htmlFor, trailing, suffix, gap = 'gap-1.5', children }: {
  label: string; description?: string; htmlFor?: string; trailing?: ReactNode; suffix?: ReactNode; gap?: string; children: ReactNode
}) {
  const labelEl = <FieldLabel htmlFor={htmlFor} className="text-xs font-medium text-foreground">{label}{suffix}</FieldLabel>
  return (
    <Field className={gap}>
      {trailing ? <div className="flex items-baseline justify-between gap-2">{labelEl}{trailing}</div> : labelEl}
      {description ? <FieldDescription className="text-xs">{description}</FieldDescription> : null}
      {children}
    </Field>
  )
}

function OptionContent({ option }: { option: WidgetChoiceOption }) {
  return (
    <span className="min-w-0 flex-1">
      <span className="flex items-center gap-1.5 text-sm font-medium leading-snug">
        {option.swatch ? <span aria-hidden="true" className="size-3 shrink-0 rounded-full ring-1 ring-border" style={{ backgroundColor: option.swatch }} /> : null}
        <span className="truncate">{option.label}</span>
        {option.badge ? <Badge variant="secondary" className="ml-auto h-4 px-1.5 text-[10px]">{option.badge}</Badge> : null}
      </span>
      {option.description ? <span className="mt-0.5 block text-xs leading-normal text-muted-foreground">{option.description}</span> : null}
    </span>
  )
}

export function WidgetInlineForm({ title, fields, submitLabel, surface, sessionId, footerLeading, onSubmitted }: {
  title: string; fields: readonly WidgetField[]; submitLabel?: string; surface: WidgetSurface
  sessionId?: string | null; footerLeading?: ReactNode; onSubmitted?: () => void
}) {
  const t = useT()
  const [values, setValues] = useState<Record<string, WidgetFieldValue>>(() => initialFormValues(fields))
  const [error, setError] = useState<string | null>(null)
  const [sending, setSending] = useState(false)

  const formatValidated = () => {
    const res = validateFormSubmission(fields, values)
    if (!res.ok) return setError(res.code === 'invalid_color' ? t('widget.invalidColor') : res.error), null
    setError(null)
    return formatWidgetFormMessage(title, res.summary, { boolOn: t('widget.boolOn'), boolOff: t('widget.boolOff') })
  }

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault()
    if (sending) return
    const msg = formatValidated()
    if (!msg) return
    setSending(true)
    try { if (await sendWidgetReply(surface, sessionId, msg)) onSubmitted?.(); else setError(t('widget.sessionUnavailable')) }
    catch (err) { setError(failureMessage(err)) } finally { setSending(false) }
  }

  return (
    <form onSubmit={(e) => void handleSubmit(e)} onKeyDown={(e) => { if (e.key === 'Enter' && (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229)) e.preventDefault() }} className="flex flex-col gap-3">
      <div className="flex flex-col gap-3">
        {fields.map((field) => (
          <WidgetInlineField key={field.name} field={field} value={values[field.name]} disabled={sending}
            onChange={(next) => { setError(null); setValues((prev) => ({ ...prev, [field.name]: next })) }} />
        ))}
      </div>
      {error ? <p role="alert" className="text-xs text-destructive">{error}</p> : null}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-glass-border/60 pt-2.5 solid:border-border">
        {footerLeading ? <div className="flex flex-wrap items-center gap-1.5">{footerLeading}</div> : null}
        <div className="ml-auto flex shrink-0 items-center gap-2">
          <Button type="button" variant="ghost" size="sm" disabled={sending} onClick={() => { const m = formatValidated(); if (m && fillWidgetPromptDraft(surface, sessionId, m)) toast.success(t('widget.filledPrompt')) }}>
            <CornerDownLeft data-icon="inline-start" />{t('widget.fillComposer')}
          </Button>
          <Button type="submit" size="sm" disabled={sending}>
            <Send data-icon="inline-start" />{sending ? t('widget.submitting') : (submitLabel ?? t('widget.sendSelection'))}
          </Button>
        </div>
      </div>
    </form>
  )
}

function WidgetInlineField({ field, value, disabled, onChange }: { field: WidgetField; value: WidgetFieldValue; disabled: boolean; onChange: (value: WidgetFieldValue) => void }) {
  const t = useT()
  const id = useId()
  const [lastValidHex, setLastValidHex] = useState(() => typeof value === 'string' && WIDGET_HEX_COLOR_RE.test(value.trim()) ? value.trim().toLowerCase() : WIDGET_DEFAULT_COLOR)

  if (field.type === 'switch') {
    return (
      <div className="flex items-center justify-between gap-3 rounded-xl border border-glass-card-border/80 bg-glass-button-background/45 px-3 py-2 solid:border-border solid:bg-background/50">
        <div className="min-w-0 flex-1">
          <label htmlFor={id} className="block cursor-pointer text-sm font-medium text-foreground">{field.label}</label>
          {field.description ? <p className="mt-0.5 text-xs text-muted-foreground">{field.description}</p> : null}
        </div>
        <Switch id={id} checked={Boolean(value)} disabled={disabled} onCheckedChange={onChange} />
      </div>
    )
  }

  if (field.type === 'choice' || field.type === 'multi_choice') {
    const isMulti = field.type === 'multi_choice', selectedList = isMulti && Array.isArray(value) ? value : [], selectedSet = new Set(selectedList)
    const maxReached = isMulti && field.maxSelected !== undefined && selectedList.length >= field.maxSelected
    const multiHint = isMulti
      ? (field.minSelected && field.maxSelected !== undefined ? t('widget.selectionRange', { min: field.minSelected, max: field.maxSelected })
        : field.minSelected ? t('widget.selectionMin', { min: field.minSelected }) : field.maxSelected !== undefined ? t('widget.selectionMax', { max: field.maxSelected }) : null) : null
    return (
      <FieldShell label={field.label} description={field.description}
        suffix={!isMulti && field.required === false ? <span className="ml-1 font-normal text-muted-foreground">({t('widget.optional')})</span> : null}
        trailing={multiHint ? <span className="text-xs text-muted-foreground">{multiHint}</span> : null}
      >
        <div role={isMulti ? undefined : 'radiogroup'} aria-label={isMulti ? undefined : field.label} className={choiceGridClass(field.options)}>
          {field.options.map((opt) => {
            if (isMulti) {
              const checked = selectedSet.has(opt.value), itemDisabled = disabled || (!checked && maxReached)
              return (
                <label key={opt.value} className={cn(choiceCardClass(checked), itemDisabled ? 'cursor-not-allowed opacity-50' : 'cursor-pointer')}>
                  <Checkbox checked={checked} disabled={itemDisabled} className="mt-0.5" onCheckedChange={() => onChange(checked ? selectedList.filter((v) => v !== opt.value) : [...selectedList, opt.value])} />
                  <OptionContent option={opt} />
                </label>
              )
            }
            const selected = value === opt.value
            return (
              <button key={opt.value} type="button" role="radio" aria-checked={selected} disabled={disabled}
                onClick={() => onChange(selected && field.required === false ? '' : opt.value)}
                className={cn(choiceCardClass(selected), 'cursor-pointer focus-visible:ring-(length:--focus-ring-width) focus-visible:ring-focus-ring focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-50')}
              >
                <span aria-hidden="true" className={cn('mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-full border transition-colors', selected ? 'border-primary bg-primary text-primary-foreground' : 'border-muted-foreground/45 bg-transparent')}>
                  {selected ? <Check className="size-2.5" /> : null}
                </span>
                <OptionContent option={opt} />
              </button>
            )
          })}
        </div>
      </FieldShell>
    )
  }

  if (field.type === 'select') {
    return (
      <FieldShell label={field.label} description={field.description} htmlFor={id}>
        <Select value={typeof value === 'string' && value ? value : undefined} disabled={disabled} onValueChange={onChange}>
          <SelectTrigger id={id} size="sm" className="w-full"><SelectValue placeholder={field.placeholder ?? t('widget.selectPlaceholder')} /></SelectTrigger>
          <SelectContent position="popper"><SelectGroup>
            {field.options.map((o) => (
              <SelectItem key={o.value} value={o.value}>
                <span className="flex items-center gap-2">
                  {o.swatch ? <span aria-hidden="true" className="size-2.5 shrink-0 rounded-full ring-1 ring-border" style={{ backgroundColor: o.swatch }} /> : null}
                  <span>{o.label}</span>
                </span>
              </SelectItem>
            ))}
          </SelectGroup></SelectContent>
        </Select>
      </FieldShell>
    )
  }

  if (field.type === 'slider') {
    const current = typeof value === 'number' && Number.isFinite(value) ? value : field.min, unit = field.unit ?? ''
    return (
      <FieldShell label={field.label} description={field.description} htmlFor={id} gap="gap-2" trailing={<span className="font-mono text-xs font-medium tabular-nums text-foreground">{current}{unit}</span>}>
        <div className="px-0.5 py-1">
          <Slider id={id} min={field.min} max={field.max} step={field.step ?? 1} value={[current]} disabled={disabled} onValueChange={(next) => { if (typeof next[0] === 'number') onChange(next[0]) }} />
          <div className="mt-1 flex justify-between text-[11px] tabular-nums text-muted-foreground"><span>{field.min}{unit}</span><span>{field.max}{unit}</span></div>
        </div>
      </FieldShell>
    )
  }

  if (field.type === 'color') {
    const rawStr = typeof value === 'string' ? value : lastValidHex
    const pickerValue = WIDGET_HEX_COLOR_RE.test(rawStr.trim()) ? rawStr.trim().toLowerCase() : lastValidHex
    const updateColor = (next: string) => { if (WIDGET_HEX_COLOR_RE.test(next.trim())) setLastValidHex(next.trim().toLowerCase()); onChange(next) }
    return (
      <FieldShell label={field.label} description={field.description} htmlFor={id}>
        <div className="flex flex-wrap items-center gap-2">
          <label className="relative flex size-8 shrink-0 cursor-pointer items-center justify-center overflow-hidden rounded-lg border border-glass-border shadow-2xs solid:border-input solid:shadow-none" style={{ backgroundColor: pickerValue }}>
            <input type="color" value={pickerValue} disabled={disabled} aria-label={field.label} onChange={(e) => updateColor(e.target.value.toLowerCase())} className="absolute inset-0 size-full cursor-pointer opacity-0" />
          </label>
          <Input id={id} value={rawStr} maxLength={7} disabled={disabled} placeholder={WIDGET_DEFAULT_COLOR} className="h-8 max-w-36 font-mono text-xs" onChange={(e) => updateColor(e.target.value)} />
          {field.presets?.length ? (
            <div className="flex flex-wrap items-center gap-1.5">
              {field.presets.map((hex) => (
                <button key={hex} type="button" disabled={disabled} aria-label={hex} title={hex} onClick={() => updateColor(hex)}
                  className={cn('size-5 cursor-pointer rounded-full ring-1 ring-border transition-transform hover:scale-110 focus-visible:ring-2 focus-visible:ring-focus-ring focus-visible:outline-none motion-reduce:transition-none', pickerValue === hex.toLowerCase() && 'ring-2 ring-primary ring-offset-1 ring-offset-background')}
                  style={{ backgroundColor: hex }} />
              ))}
            </div>
          ) : null}
        </div>
      </FieldShell>
    )
  }

  const commonProps = { id, maxLength: field.maxLength, placeholder: field.placeholder, value: typeof value === 'string' ? value : '', disabled, onChange: (e: { target: { value: string } }) => onChange(e.target.value) }
  return (
    <FieldShell label={field.label} description={field.description} htmlFor={id} suffix={field.required ? <span className="ml-1 text-destructive">*</span> : null}>
      {field.type === 'textarea' ? <Textarea {...commonProps} rows={field.rows ?? 3} /> : <Input {...commonProps} />}
    </FieldShell>
  )
}
