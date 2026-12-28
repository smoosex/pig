/**
 * Lightweight shared store for live browser/terminal mention metadata and hover-to-locate
 * highlights across the `@` menu, composer chips, split panes, and top tab strip.
 * Terminal readers register lazily from `terminal/runtime.ts` so xterm stays out of the cold bundle.
 */
import { create } from 'zustand'
import { api } from '../ipc/api'

export interface BrowserLiveMeta {
  title: string
  url: string
}

export interface TerminalLiveMeta {
  title: string
  cwd: string
}

type TerminalInfoReader = (terminalId: string) => TerminalLiveMeta | null

let terminalInfoReader: TerminalInfoReader | null = null
let browserSubscribed = false
const inFlightBrowser = new Set<string>()

export function registerTerminalInfoReader(reader: TerminalInfoReader): void {
  terminalInfoReader = reader
}

export function readTerminalLiveMeta(terminalId: string): TerminalLiveMeta | null {
  return terminalInfoReader ? terminalInfoReader(terminalId) : null
}

interface TabMentionMetaState {
  browsers: Record<string, BrowserLiveMeta>
  terminalRevision: number
  highlightedTabId: string | null
  setHighlightedTabId: (tabId: string | null) => void
  ensureBrowserMeta: (browserIds: readonly string[]) => void
  bumpTerminalRevision: () => void
}

function sameBrowserMeta(a: BrowserLiveMeta | undefined, b: BrowserLiveMeta): boolean {
  return Boolean(a && a.title === b.title && a.url === b.url)
}

export const useTabMentionMetaStore = create<TabMentionMetaState>((set, get) => ({
  browsers: {},
  terminalRevision: 0,
  highlightedTabId: null,

  setHighlightedTabId: (tabId) => {
    if (get().highlightedTabId === tabId) return
    set({ highlightedTabId: tabId })
  },

  bumpTerminalRevision: () => {
    set((state) => ({ terminalRevision: state.terminalRevision + 1 }))
  },

  ensureBrowserMeta: (browserIds) => {
    if (browserIds.length === 0) return
    const browserApi = api?.browser
    if (!browserApi) return

    const accept = (state: { browserId: string; title?: string; url?: string }) => {
      if (!state?.browserId) return
      const next: BrowserLiveMeta = { title: state.title ?? '', url: state.url ?? '' }
      set((cur) => (sameBrowserMeta(cur.browsers[state.browserId], next)
        ? cur
        : { browsers: { ...cur.browsers, [state.browserId]: next } }))
    }

    if (!browserSubscribed && typeof browserApi.onState === 'function') {
      browserSubscribed = true
      browserApi.onState(accept)
    }

    if (typeof browserApi.getState !== 'function') return
    const current = get().browsers
    for (const id of browserIds) {
      if (current[id] || inFlightBrowser.has(id)) continue
      inFlightBrowser.add(id)
      void browserApi.getState(id).then(
        (state) => {
          inFlightBrowser.delete(id)
          accept(state)
        },
        () => {
          inFlightBrowser.delete(id)
        }
      )
    }
  }
}))
