import { clsx, type ClassValue } from "clsx"
import { extendTailwindMerge } from "tailwind-merge"

export const hideScroll = '[scrollbar-width:none] [&::-webkit-scrollbar]:hidden'

// Bleed native 6px scrollbar tracks into the container's right padding so thumbs hug the outer edge
// while inner rows stay right-aligned with headers/inputs (paired with `--scrollbar-size: 6px`).
export const popoverTightScroll = '-mr-1.5 [scrollbar-gutter:stable]'
export const popoverScroll = '-mr-2 pr-0.5 [scrollbar-gutter:stable]'
export const dialogScroll = '-mr-3.5 pr-2 [scrollbar-gutter:stable]'
export const dialogCommandScroll = '-mr-4.5 pr-3 [scrollbar-gutter:stable]'

/**
 * The `--shadow-glass-*` theme tokens are box-shadow sizes. tailwind-merge does not know them and would
 * read `shadow-glass-card` as a shadow color, so a caller's `shadow-none` could not replace it.
 */
const twMerge = extendTailwindMerge({
  extend: { theme: { shadow: [(value: string) => value.startsWith('glass-')] } }
})

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}
