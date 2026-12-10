/** Pig's Jade Quatrefoil application icon, automatically matching Light and Dark appearances. */
import pigIconDark from '../assets/pig-icon-dark.webp'
import pigIconLight from '../assets/pig-icon-light.webp'
import { cn } from '../lib/utils'

export function PigIcon({ className }: { className?: string }) {
  return (
    <span aria-hidden="true" className={cn('inline-block shrink-0 select-none', className)}>
      <img
        src={pigIconLight}
        alt=""
        draggable={false}
        className="size-full object-contain drop-shadow-sm dark:hidden"
      />
      <img
        src={pigIconDark}
        alt=""
        draggable={false}
        className="hidden size-full object-contain drop-shadow-md dark:block"
      />
    </span>
  )
}
