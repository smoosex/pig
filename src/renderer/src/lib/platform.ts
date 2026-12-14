/** Chromium reports `MacIntel` on every Mac; DOM test environments derive theirs from `Darwin`. */
export const IS_MAC = /Mac|Darwin/.test(navigator.platform)

/** Reserve macOS traffic-light space on the left, or native titleBarOverlay caption controls on the right. */
export function titlebarInsets(isMac: boolean): { leading: string; trailing: string } {
  return isMac
    ? { leading: 'pl-20', trailing: 'pr-3' }
    : {
        leading: 'pl-3',
        // 9.25rem (148px) covers Win11's ~138px caption buttons + breathing room, expanding if OS overlay reports wider.
        trailing: 'pr-[max(9.25rem,calc(100vw-env(titlebar-area-x,0px)-env(titlebar-area-width,100vw)+0.5rem))]'
      }
}

export const TITLEBAR_LEADING_INSET = titlebarInsets(IS_MAC).leading
export const TITLEBAR_TRAILING_INSET = titlebarInsets(IS_MAC).trailing
