/**
 * Shared Liquid Glass surface primitives built strictly from Pig's `glass.css` tokens.
 * Combines translucent pane fill, vertical specular sheen, and 4-sided refractive bevel shadows
 * (falling back cleanly to flat semantic surfaces in `solid:` mode, with zero `backdrop-filter`).
 */

/** Elevated outer crystal glass frame (main onboarding stage, interactive demo showcase). */
export const glassStageSurface =
  'border border-glass-card-border bg-glass-content-background bg-[image:var(--glass-pane-sheen)] shadow-glass-pane solid:border-border solid:bg-chat-background solid:bg-none solid:shadow-md'

/** Elevated interactive 3D glass card (option tiles, provider cards, feature tabs, guide blocks). */
export const glassCardSurface =
  'border border-glass-card-border bg-glass-button-background/45 bg-[image:var(--glass-pane-sheen)] shadow-glass-pane solid:border-border solid:bg-muted/50 solid:bg-none solid:shadow-2xs'

export const glassCardInteractive =
  'border border-glass-card-border bg-glass-button-background/45 bg-[image:var(--glass-pane-sheen)] shadow-glass-pane transition-[background-color,border-color,box-shadow,color,transform] duration-150 ease-out hover:border-glass-button-border hover:bg-glass-button-background/75 hover:shadow-glass-button-hover active:translate-y-px motion-reduce:transition-none solid:border-border solid:bg-muted/50 solid:bg-none solid:shadow-2xs solid:hover:bg-muted solid:hover:shadow-2xs'

/** Active/selected 3D primary-tinted crystal card with top rim highlight and subtle primary lift. */
export const glassCardSelected =
  'border border-primary/55 bg-primary/16 bg-[image:var(--glass-button-sheen)] text-foreground shadow-[0_6px_18px_-6px_color-mix(in_srgb,var(--primary)_45%,transparent),var(--glass-card-edge-shadow)] transition-[background-color,border-color,box-shadow,color] duration-150 ease-out motion-reduce:transition-none solid:border-primary/50 solid:bg-primary/12 solid:bg-none solid:shadow-xs'

/** Success-tinted 3D crystal card (connected provider state). */
export const glassCardConnected =
  'border border-success/45 bg-success/12 bg-[image:var(--glass-button-sheen)] shadow-[0_6px_16px_-6px_color-mix(in_srgb,var(--success)_38%,transparent),var(--glass-card-edge-shadow)] transition-[background-color,border-color,box-shadow] duration-150 ease-out motion-reduce:transition-none solid:border-success/35 solid:bg-success/10 solid:bg-none solid:shadow-none'

/** Raised inner sub-panel inside a glass showcase or dialog. */
export const glassSubCard =
  'border border-glass-card-border bg-glass-prompt-foreground/5 bg-[image:var(--glass-badge-sheen)] shadow-glass-badge solid:border-border solid:bg-background/80 solid:bg-none solid:shadow-none'

/** Subtle recessed channel for segmented tabs, step nav bars, and progress tracks. */
export const glassRecessedRail =
  'border border-glass-border bg-glass-prompt-foreground/5 shadow-[inset_0_1px_2px_rgb(0_0_0_/_0.18)] solid:border-transparent solid:bg-muted/65 solid:shadow-none'

/** Raised 3D glass tab sitting inside a recessed rail (matches TabsTrigger optics). */
export const glassRaisedTab =
  'border border-glass-button-border bg-glass-button-background bg-[image:var(--glass-button-sheen)] shadow-glass-button solid:border-border/70 solid:bg-background solid:bg-none solid:shadow-2xs'

/** Recessed progress track with subtle inner depth. */
export const glassProgressTrack =
  'overflow-hidden rounded-full bg-glass-prompt-foreground/12 shadow-[inset_0_1px_1.5px_rgb(0_0_0_/_0.22)] solid:bg-muted solid:shadow-none'

/** 3D crystal pill button (StarterPrompts chips, QuickStart sidebar capsule). */
export const glassPillInteractive =
  'border border-glass-card-border bg-glass-pane-background bg-[image:var(--glass-button-sheen)] shadow-glass-button transition-[background-color,border-color,color,box-shadow,transform] duration-150 ease-out hover:border-glass-button-border hover:bg-glass-prompt-foreground/8 hover:shadow-glass-button-hover active:translate-y-px motion-reduce:transition-none solid:border-border solid:bg-muted/60 solid:bg-none solid:shadow-none solid:hover:bg-muted solid:hover:shadow-none'

/** Raised mini chip / icon badge with top specular bevel. */
export const glassChipSurface =
  'border border-glass-card-border bg-glass-prompt-foreground/7 bg-[image:var(--glass-badge-sheen)] shadow-glass-badge solid:border-border solid:bg-muted solid:bg-none solid:shadow-none'
