/** Chromium reports `MacIntel` on every Mac; DOM test environments derive theirs from `Darwin`. */
export const IS_MAC = /Mac|Darwin/.test(navigator.platform)

/** Reserve macOS traffic-light space on the left, or custom Pig window controls on the right. */
export function titlebarInsets(isMac: boolean): { leading: string; trailing: string } {
  return isMac
    ? { leading: 'pl-20', trailing: 'pr-3' }
    : { leading: 'pl-3', trailing: 'pr-30' }
}

export const TITLEBAR_LEADING_INSET = titlebarInsets(IS_MAC).leading
export const TITLEBAR_TRAILING_INSET = titlebarInsets(IS_MAC).trailing
