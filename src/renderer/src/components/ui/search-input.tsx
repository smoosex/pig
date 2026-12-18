/**
 * Shared search input and hover-revealed solid circular clear button (knockout X icon).
 * Reuse `SearchInput` for standalone search boxes and `SearchClearButton` inside `InputGroup` or
 * custom search containers marked with `group/search-input`.
 */
import * as React from 'react'
import { X } from 'lucide-react'
import { useT } from '@/hooks/useT'
import { cn } from '@/lib/utils'
import { Input } from '@/components/ui/input'

export function SearchClearButton({
  onClick,
  disabled = false,
  className,
  ariaLabel
}: {
  onClick: () => void
  disabled?: boolean
  className?: string
  ariaLabel?: string
}) {
  const t = useT()
  return (
    <button
      type="button"
      data-slot="search-clear"
      disabled={disabled}
      aria-label={ariaLabel ?? t('common.clearSearch')}
      onMouseDown={(event) => event.preventDefault()}
      onClick={(event) => {
        event.stopPropagation()
        onClick()
      }}
      className={cn(
        'group/search-clear pointer-events-none inline-flex size-4 shrink-0 cursor-pointer items-center justify-center rounded-full opacity-0 outline-none transition-opacity duration-100 motion-reduce:transition-none',
        'group-hover/search-input:pointer-events-auto group-hover/search-input:opacity-100 group-hover/input-group:pointer-events-auto group-hover/input-group:opacity-100',
        'focus-visible:pointer-events-auto focus-visible:opacity-100 focus-visible:ring-(length:--focus-ring-width) focus-visible:ring-focus-ring',
        'disabled:pointer-events-none disabled:opacity-0',
        className
      )}
    >
      <span
        aria-hidden="true"
        className="inline-flex size-3.5 items-center justify-center rounded-full bg-muted-foreground/45 text-popover transition-colors group-hover/search-clear:bg-muted-foreground/75 motion-reduce:transition-none"
      >
        <X className="size-2.5" strokeWidth={2.75} />
      </span>
    </button>
  )
}

export const SearchInput = React.forwardRef<
  HTMLInputElement,
  React.ComponentProps<'input'> & {
    onClear?: () => void
    clearLabel?: string
    containerClassName?: string
  }
>(function SearchInput(
  { className, containerClassName, value, disabled, onClear, clearLabel, ...props },
  forwardedRef
) {
  const hasValue = typeof value === 'string' ? value.length > 0 : typeof value === 'number'
  const showClear = hasValue && !disabled && Boolean(onClear)

  return (
    <div className={cn('group/search-input relative w-full min-w-0', containerClassName)}>
      <Input
        ref={forwardedRef}
        value={value}
        disabled={disabled}
        className={cn(showClear && 'pr-7', className)}
        {...props}
      />
      {showClear ? (
        <SearchClearButton
          onClick={onClear!}
          ariaLabel={clearLabel}
          className="absolute top-1/2 right-1.5 -translate-y-1/2"
        />
      ) : null}
    </div>
  )
})
