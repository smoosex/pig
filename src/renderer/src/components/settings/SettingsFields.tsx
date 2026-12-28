import type { ReactNode } from 'react'

export function SettingsRow({
  title,
  description,
  children
}: {
  title: string
  description: string
  children: ReactNode
}) {
  return (
    <div data-settings-row={title} className="flex scroll-mt-4 items-center gap-6 px-4 py-3">
      <div className="min-w-0 flex-1">
        <div className="text-sm font-medium">{title}</div>
        <p className="text-xs text-muted-foreground">{description}</p>
      </div>
      <div className="shrink-0">{children}</div>
    </div>
  )
}

export function SettingsCard({ children }: { children: ReactNode }) {
  return (
    <div className="overflow-hidden rounded-xl border border-foreground/10 [&>*+*]:relative [&>*+*]:before:absolute [&>*+*]:before:inset-x-4 [&>*+*]:before:top-0 [&>*+*]:before:h-px [&>*+*]:before:bg-border/50 [&>*+*]:before:content-['']">
      {children}
    </div>
  )
}

export function SettingsCardSkeleton({ rows = 3, label }: { rows?: number; label?: string }) {
  return (
    <div role="status" aria-label={label}>
      <SettingsCard>
        {Array.from({ length: rows }, (_, index) => (
          <div key={index} className="flex items-center justify-between gap-6 px-4 py-3.5">
            <div className="flex min-w-0 flex-1 flex-col gap-1.5">
              <div className="h-4 w-28 rounded bg-foreground/8 motion-safe:animate-pulse" />
              <div className="h-3 w-52 max-w-full rounded bg-foreground/5 motion-safe:animate-pulse" />
            </div>
            <div className="h-7 w-20 shrink-0 rounded-md bg-foreground/6 motion-safe:animate-pulse" />
          </div>
        ))}
      </SettingsCard>
      {label ? <span className="sr-only">{label}</span> : null}
    </div>
  )
}
