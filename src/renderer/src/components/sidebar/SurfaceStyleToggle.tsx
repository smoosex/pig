/** The material switch is a single lens orb toggling between Glass and Solid instantaneously. */
import { Droplet, Square } from 'lucide-react'
import { Switch as SwitchPrimitive } from 'radix-ui'
import type { ComponentProps } from 'react'
import type { SurfaceStyle } from '../../../../shared/api'
import { cn } from '../../lib/utils'

export function SurfaceStyleToggle({ value, onChange, ...props }: {
  value: SurfaceStyle
  onChange: (value: SurfaceStyle) => void
} & Omit<ComponentProps<typeof SwitchPrimitive.Root>, 'checked' | 'onCheckedChange' | 'onChange' | 'value'>) {
  const glass = value === 'glass'
  return (
    <SwitchPrimitive.Root
      {...props}
      checked={glass}
      onCheckedChange={(checked) => onChange(checked ? 'glass' : 'solid')}
      className="relative flex size-5.5 shrink-0 cursor-pointer items-center justify-center rounded-full bg-glass-orb-background bg-[image:var(--glass-orb-sheen)] text-glass-prompt-foreground shadow-glass-orb outline-none focus-visible:ring-(length:--focus-ring-width) focus-visible:ring-focus-ring solid:bg-background solid:bg-none solid:text-foreground solid:shadow-none solid:ring-1 solid:ring-sidebar-border"
    >
      <Droplet aria-hidden="true" className={cn('absolute size-3', !glass && 'hidden')} />
      <Square aria-hidden="true" className={cn('absolute size-2.5', glass && 'hidden')} />
    </SwitchPrimitive.Root>
  )
}
