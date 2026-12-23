/**
 * Glass-framed user message image collage shared between Workspace (`UserBubble`) and Bot (`BotUserMessageRow`).
 * Adapts cleanly from 1 natural-aspect image to 2–6 tiled grids and caps visible tiles at 6 with a floating `+N` badge.
 */
import type { ReactNode } from 'react'
import { useT } from '../hooks/useT'
import { cn } from '../lib/utils'
import { ImageCopyContextMenu } from './ImageCopyContextMenu'

export const MAX_VISIBLE_USER_IMAGES = 6

/** Constrains a paired text bubble beneath `UserMessageImages` to the gallery width without widening the stack. */
export const pairedUserBubbleWidthClass = 'w-0 min-w-full'

/**
 * Pairs `UserMessageImages` with a text bubble below it so the column takes its intrinsic width
 * solely from the image gallery while the bubble fills and wraps within that width.
 */
export function UserMessageMediaStack({
  children,
  className
}: {
  children: ReactNode
  className?: string
}) {
  return (
    <div
      data-user-media-stack=""
      className={cn('flex w-fit max-w-full min-w-0 flex-col gap-1 self-end', className)}
    >
      {children}
    </div>
  )
}

export interface UserMessageImageItem {
  key: string | number
  src: string
}

function gridLayoutClass(count: number): string {
  switch (count) {
    case 1:
      return 'w-fit max-w-80'
    case 2:
      return 'grid w-72 max-w-full grid-cols-2 gap-1'
    case 3:
      return 'grid w-92 max-w-full grid-cols-3 gap-1'
    case 4:
      return 'grid w-76 max-w-full grid-cols-2 gap-1'
    case 5:
      return 'grid w-92 max-w-full grid-cols-6 gap-1'
    default:
      return 'grid w-92 max-w-full grid-cols-3 gap-1'
  }
}

function tileLayoutClass(count: number, index: number): string {
  if (count === 1) return 'block w-full'
  if (count === 2 || count === 4) return 'aspect-square w-full'
  if (count === 5) return index < 2 ? 'col-span-3 aspect-[4/3] w-full' : 'col-span-2 aspect-square w-full'
  return 'aspect-[4/5] w-full'
}

export function UserMessageImages({
  images,
  attachedToText,
  captionLength = 0,
  onSelect,
  className
}: {
  images: readonly UserMessageImageItem[]
  /** Softens the bottom corners when paired directly above a text bubble. */
  attachedToText: boolean
  captionLength?: number
  onSelect: (index: number) => void
  className?: string
}) {
  const t = useT()
  if (images.length === 0) return null

  const visible = images.slice(0, MAX_VISIBLE_USER_IMAGES)
  const overflowCount = Math.max(0, images.length - MAX_VISIBLE_USER_IMAGES)
  const isSingle = visible.length === 1
  // Give longer captions more line width without measuring each message on resize.
  const wide = attachedToText && captionLength > 80
  const width = Math.min(40, Math.max(isSingle ? 20 : 23, 20 + (captionLength - 80) / 12))

  return (
    <div
      data-user-images
      data-attached-to-text={attachedToText ? '' : undefined}
      className={cn(
        'w-fit max-w-full p-1.5',
        'bg-glass-popover-background bg-[image:var(--glass-popover-sheen)] shadow-glass-bubble',
        'transition-[background-color,box-shadow] duration-200 motion-reduce:transition-none',
        'solid:bg-user-message-background solid:bg-none solid:shadow-none solid:ring-1 solid:ring-inset solid:ring-border/60',
        attachedToText ? 'rounded-t-2xl rounded-b-sm' : 'rounded-2xl',
        className
      )}
    >
      <div
        className={cn(
          'overflow-hidden',
          attachedToText ? 'rounded-t-[10px] rounded-b-xs' : 'rounded-[10px]',
          gridLayoutClass(visible.length),
          wide && 'max-w-full items-start'
        )}
        style={wide ? { width: `${width}rem` } : undefined}
      >
        {visible.map(({ key, src }, index) => {
          const isOverflowTile = index === MAX_VISIBLE_USER_IMAGES - 1 && overflowCount > 0
          return (
            <ImageCopyContextMenu key={key} src={src}>
              <button
                type="button"
                data-user-image-tile={index}
                aria-label={t('composer.previewImage')}
                onClick={() => onSelect(index)}
                className={cn(
                  'group/tile relative cursor-pointer overflow-hidden bg-muted/35 p-0 text-left outline-none',
                  'focus-visible:ring-2 focus-visible:ring-focus-ring focus-visible:ring-inset',
                  tileLayoutClass(visible.length, index),
                  wide && 'aspect-auto'
                )}
              >
                <img
                  src={src}
                  alt=""
                  loading="lazy"
                  decoding="async"
                  className={cn(
                    wide
                      ? 'block w-full h-auto'
                      : isSingle
                        ? 'block max-h-72 max-w-full min-h-20 min-w-28 w-auto object-cover'
                        : 'block size-full object-cover',
                    'transition-transform duration-200 group-hover/tile:scale-[1.025] motion-reduce:transition-none'
                  )}
                />
                {isOverflowTile ? (
                  <span
                    data-user-images-overflow
                    className={cn(
                      'pointer-events-none absolute right-2 bottom-2 z-10 inline-flex h-6 min-w-9 items-center justify-center rounded-full px-2 text-xs font-semibold tabular-nums',
                      'bg-glass-popover-background bg-[image:var(--glass-popover-sheen)] text-glass-prompt-foreground shadow-glass-button ring-1 ring-glass-card-border',
                      'solid:bg-popover/95 solid:bg-none solid:text-foreground solid:shadow-sm solid:ring-border'
                    )}
                  >
                    +{overflowCount}
                  </span>
                ) : null}
              </button>
            </ImageCopyContextMenu>
          )
        })}
      </div>
    </div>
  )
}
