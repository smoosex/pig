/** Material changes only surfaces and tints; both styles share hover motion and stable selection. */
const transition = 'transition-colors duration-100 ease-out motion-reduce:transition-none'

export const sidebarSurfaceHover = `${transition} hover:bg-sidebar-foreground/6! solid:hover:bg-sidebar-accent!`

/**
 * Rows own every button background, including hover/expanded and hold-to-confirm idle/confirmed.
 * Foregrounds remain caller-owned; hold feedback uses its progress ring and red/green icon,
 * deliberately without a confirmed-state fill.
 */
export const sidebarButtonSurface = '!bg-transparent'

const selectedSurface = `${transition} bg-sidebar-foreground/12 hover:bg-sidebar-foreground/12! solid:bg-sidebar-accent solid:hover:bg-sidebar-accent!`

export function sidebarRowSurface(selected: boolean): string {
  return selected ? selectedSurface : `${transition} hover:bg-transparent!`
}

export const sidebarSurfaceToggle = `${sidebarSurfaceHover} data-[state=on]:bg-sidebar-foreground/12 data-[state=on]:hover:bg-sidebar-foreground/12! aria-pressed:bg-sidebar-foreground/12 aria-pressed:hover:bg-sidebar-foreground/12! solid:data-[state=on]:bg-sidebar-accent solid:data-[state=on]:hover:bg-sidebar-accent! solid:aria-pressed:bg-sidebar-accent solid:aria-pressed:hover:bg-sidebar-accent!`

/** Fixed 28px slot keeping 22px glass orbs aligned with Solid icon-sm buttons and BotOrbButton. */
export const glassOrbSlot = 'flex size-7 shrink-0 items-center justify-center'

/**
 * Matches SurfaceStyleToggle's lens orb in Glass while keeping Solid's flat icon-sm ghost button.
 * Icons scale to 12px inside the 22px orb and restore to 16px in Solid.
 */
export const glassOrbIconButton =
  "relative inline-flex size-5.5 shrink-0 cursor-pointer items-center justify-center rounded-full bg-glass-orb-background bg-[image:var(--glass-orb-sheen)] text-glass-prompt-foreground shadow-glass-orb outline-none transition-[transform,color,background-color,opacity] duration-150 hover:scale-105 active:scale-95 focus-visible:ring-(length:--focus-ring-width) focus-visible:ring-focus-ring disabled:pointer-events-none disabled:opacity-50 motion-reduce:transition-none [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-3 solid:size-7 solid:rounded-[min(var(--radius-md),12px)] solid:bg-transparent solid:bg-none solid:text-sidebar-foreground solid:shadow-none solid:hover:scale-100 solid:hover:bg-sidebar-accent solid:active:scale-100 solid:active:not-aria-[haspopup]:translate-y-px solid:[&_svg:not([class*='size-'])]:size-4"
