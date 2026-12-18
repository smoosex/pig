/**
 * Renderer Zustand mirror of main-process app update state (`src/main/updater/service.ts`).
 */
import { create } from 'zustand'
import type { UpdateState } from '../../../shared/updater'
import { api } from '../ipc/api'
import { failureMessage } from '../lib/ipc-error'

interface UpdaterStoreState {
  state: UpdateState | null
  actionError: string | null
  scrollToken: number
  load: () => Promise<UpdateState | null>
  requestScrollToCard: () => void
  consumeScrollToCard: () => void
  check: (manual?: boolean) => Promise<void>
  download: () => Promise<void>
  cancelDownload: () => Promise<void>
  install: () => Promise<void>
  openReleasePage: () => Promise<void>
  setAutoCheck: (enabled: boolean) => Promise<void>
  skipVersion: (version: string | null) => Promise<void>
}

export const useUpdaterStore = create<UpdaterStoreState>((set) => ({
  state: null,
  actionError: null,
  scrollToken: 0,

  requestScrollToCard: () => set((cur) => ({ scrollToken: cur.scrollToken + 1 })),
  consumeScrollToCard: () => set({ scrollToken: 0 }),

  load: async () => {
    if (!api.updater) return null
    try {
      const next = await api.updater.getState()
      set({ state: next, actionError: null })
      return next
    } catch {
      return null
    }
  },

  check: async (manual = true) => {
    if (!api.updater) return
    set({ actionError: null })
    try {
      const next = await api.updater.check(manual)
      set({ state: next })
    } catch (error) {
      set({ actionError: failureMessage(error) })
    }
  },

  download: async () => {
    if (!api.updater) return
    set({ actionError: null })
    try {
      const next = await api.updater.download()
      set({ state: next })
    } catch (error) {
      set({ actionError: failureMessage(error) })
    }
  },

  cancelDownload: async () => {
    if (!api.updater) return
    set({ actionError: null })
    try {
      const next = await api.updater.cancelDownload()
      set({ state: next })
    } catch (error) {
      set({ actionError: failureMessage(error) })
    }
  },

  install: async () => {
    if (!api.updater) return
    set({ actionError: null })
    try {
      await api.updater.install()
    } catch (error) {
      set({ actionError: failureMessage(error) })
    }
  },

  openReleasePage: async () => {
    if (!api.updater) return
    set({ actionError: null })
    try {
      await api.updater.openReleasePage()
    } catch (error) {
      set({ actionError: failureMessage(error) })
    }
  },

  setAutoCheck: async (enabled) => {
    if (!api.updater) return
    set({ actionError: null })
    try {
      const next = await api.updater.setAutoCheck(enabled)
      set({ state: next })
    } catch (error) {
      set({ actionError: failureMessage(error) })
    }
  },

  skipVersion: async (version) => {
    if (!api.updater) return
    set({ actionError: null })
    try {
      const next = await api.updater.skipVersion(version)
      set({ state: next })
    } catch (error) {
      set({ actionError: failureMessage(error) })
    }
  }
}))

export function subscribeUpdaterEvents(): () => void {
  if (!api.updater) return () => {}
  void useUpdaterStore.getState().load()
  return api.updater.onStateChanged((next) => {
    useUpdaterStore.setState({ state: next, actionError: null })
  })
}
