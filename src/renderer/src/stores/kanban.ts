/**
 * Renderer Zustand store for Pig's local Kanban board:
 * - Subscribes to `kanban:changed` with monotonic revision guards so stale snapshots never overwrite newer state
 * - Owns board/list view preference, sidebar project scope filter, search query, and global Issue create/detail dialog state
 */
import { create } from 'zustand'
import {
  isKanbanStatus,
  KANBAN_STATUSES,
  type KanbanCreateInput,
  type KanbanIssue,
  type KanbanPriority,
  type KanbanSnapshot,
  type KanbanStatus,
  type KanbanUpdateInput
} from '../../../shared/kanban'
import { api } from '../ipc/api'
import { failureMessage } from '../lib/ipc-error'

const HIDDEN_STATUSES_STORAGE_KEY = 'pig:kanban:hidden-statuses'
const DEFAULT_HIDDEN_STATUSES: KanbanStatus[] = ['canceled']

function readStoredHiddenStatuses(): KanbanStatus[] {
  try {
    if (typeof localStorage === 'undefined') return DEFAULT_HIDDEN_STATUSES
    const raw = localStorage.getItem(HIDDEN_STATUSES_STORAGE_KEY)
    if (!raw) return DEFAULT_HIDDEN_STATUSES
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return DEFAULT_HIDDEN_STATUSES
    const valid = new Set(parsed.filter(isKanbanStatus))
    return KANBAN_STATUSES.filter((s) => valid.has(s))
  } catch {
    return DEFAULT_HIDDEN_STATUSES
  }
}

function writeStoredHiddenStatuses(statuses: readonly KanbanStatus[]): void {
  try {
    if (typeof localStorage === 'undefined') return
    localStorage.setItem(HIDDEN_STATUSES_STORAGE_KEY, JSON.stringify(statuses))
  } catch {
    // Ignore storage quota / sandbox errors.
  }
}

export type KanbanProjectScope = 'all' | 'unassigned' | string
export type KanbanViewMode = 'board' | 'list'

export type KanbanDialogState =
  | null
  | {
      mode: 'create'
      defaultProjectCwd: string | null
      defaultStatus?: KanbanStatus
    }
  | {
      mode: 'edit'
      number: number
    }

export interface KanbanStoreState {
  loaded: boolean
  loading: boolean
  error: string | null
  revision: number
  nextNumber: number
  items: KanbanIssue[]

  viewMode: KanbanViewMode
  projectScope: KanbanProjectScope
  priorityFilter: KanbanPriority[]
  labelFilter: string[]
  statusFilter: KanbanStatus[]
  filterDrawerOpen: boolean
  searchQuery: string
  hiddenStatuses: KanbanStatus[]
  dialog: KanbanDialogState
  deleteConfirmNumber: number | null

  init: () => Promise<void>
  applySnapshot: (snapshot: KanbanSnapshot) => void
  setViewMode: (mode: KanbanViewMode) => void
  setProjectScope: (scope: KanbanProjectScope) => void
  togglePriorityFilter: (priority: KanbanPriority) => void
  toggleLabelFilter: (label: string) => void
  toggleStatusFilter: (status: KanbanStatus) => void
  clearFilters: () => void
  setFilterDrawerOpen: (open: boolean) => void
  toggleFilterDrawer: () => void
  setSearchQuery: (query: string) => void
  setColumnHidden: (status: KanbanStatus, hidden: boolean) => void
  openCreateDialog: (options?: { projectCwd?: string | null; status?: KanbanStatus }) => void
  openIssueDialog: (number: number) => void
  closeDialog: () => void
  openDeleteConfirm: (number: number) => void
  closeDeleteConfirm: () => void

  createIssue: (input: KanbanCreateInput) => Promise<KanbanIssue>
  updateIssue: (input: KanbanUpdateInput) => Promise<KanbanIssue>
  deleteIssue: (number: number) => Promise<void>
  copyIssue: (number: number) => Promise<string>
}

let unsubscribeKanban: (() => void) | null = null
let initPromise: Promise<void> | null = null

export function countActiveKanbanFilters(
  state: Pick<KanbanStoreState, 'projectScope' | 'priorityFilter' | 'labelFilter' | 'statusFilter'>
): number {
  return (
    (state.projectScope !== 'all' ? 1 : 0) +
    state.priorityFilter.length +
    state.labelFilter.length +
    state.statusFilter.length
  )
}

function toggleInList<T>(list: readonly T[], value: T, normalize?: (item: T) => string): T[] {
  const key = normalize ? normalize(value) : value
  const exists = list.some((item) => (normalize ? normalize(item) : item) === key)
  return exists
    ? list.filter((item) => (normalize ? normalize(item) : item) !== key)
    : [...list, value]
}

export const useKanbanStore = create<KanbanStoreState>((set, get) => ({
  loaded: false,
  loading: false,
  error: null,
  revision: -1,
  nextNumber: 1,
  items: [],

  viewMode: 'board',
  projectScope: 'all',
  priorityFilter: [],
  labelFilter: [],
  statusFilter: [],
  filterDrawerOpen: false,
  searchQuery: '',
  hiddenStatuses: readStoredHiddenStatuses(),
  dialog: null,
  deleteConfirmNumber: null,

  init: async () => {
    if (!api?.kanban) return
    if (get().loaded) return
    if (initPromise) return initPromise
    set({ loading: true, error: null })
    initPromise = (async () => {
      try {
        unsubscribeKanban ??= api.kanban.onChanged((snapshot) => {
          get().applySnapshot(snapshot)
        })
        const snapshot = await api.kanban.getSnapshot()
        get().applySnapshot(snapshot)
      } catch (error) {
        set({ loading: false, error: failureMessage(error) })
      } finally {
        initPromise = null
      }
    })()
    return initPromise
  },

  applySnapshot: (snapshot) => {
    set((state) => {
      if (state.loaded && snapshot.revision < state.revision) {
        return state
      }
      return {
        loaded: true,
        loading: false,
        error: null,
        revision: snapshot.revision,
        nextNumber: snapshot.nextNumber,
        items: snapshot.items,
        ...(state.deleteConfirmNumber !== null &&
        !snapshot.items.some((item) => item.number === state.deleteConfirmNumber)
          ? { deleteConfirmNumber: null }
          : {})
      }
    })
  },

  setViewMode: (viewMode) => set({ viewMode }),
  setProjectScope: (projectScope) => set({ projectScope }),
  togglePriorityFilter: (priority) =>
    set((s) => ({ priorityFilter: toggleInList(s.priorityFilter, priority) })),
  toggleLabelFilter: (label) =>
    set((s) => ({ labelFilter: toggleInList(s.labelFilter, label, (v) => v.toLowerCase()) })),
  toggleStatusFilter: (status) =>
    set((s) => ({ statusFilter: toggleInList(s.statusFilter, status) })),
  clearFilters: () =>
    set({ projectScope: 'all', priorityFilter: [], labelFilter: [], statusFilter: [] }),
  setFilterDrawerOpen: (filterDrawerOpen) => set({ filterDrawerOpen }),
  toggleFilterDrawer: () => set((s) => ({ filterDrawerOpen: !s.filterDrawerOpen })),
  setSearchQuery: (searchQuery) => set({ searchQuery }),
  setColumnHidden: (status, hidden) => {
    set((state) => {
      const setNext = new Set(state.hiddenStatuses)
      if (hidden) setNext.add(status)
      else setNext.delete(status)
      const hiddenStatuses = KANBAN_STATUSES.filter((s) => setNext.has(s))
      writeStoredHiddenStatuses(hiddenStatuses)
      return { hiddenStatuses }
    })
  },

  openCreateDialog: (options) => {
    const scope = get().projectScope
    const inferredProject =
      options?.projectCwd !== undefined
        ? options.projectCwd
        : scope === 'all' || scope === 'unassigned'
          ? null
          : scope
    set({
      dialog: {
        mode: 'create',
        defaultProjectCwd: inferredProject,
        defaultStatus: options?.status
      }
    })
  },

  openIssueDialog: (number) => {
    set({ dialog: { mode: 'edit', number } })
  },

  closeDialog: () => set({ dialog: null }),

  openDeleteConfirm: (number) => set({ deleteConfirmNumber: number }),

  closeDeleteConfirm: () => set({ deleteConfirmNumber: null }),

  createIssue: async (input) => {
    const { issue, snapshot } = await api.kanban.create(input)
    get().applySnapshot(snapshot)
    return issue
  },

  updateIssue: async (input) => {
    const prevState = get()
    const baseRevision = prevState.revision
    const previousItems = prevState.items

    if (input.images === undefined) {
      const idx = previousItems.findIndex((item) => item.number === input.number)
      if (idx >= 0) {
        const current = previousItems[idx]
        const nextStatus = input.status ?? current.status
        const now = Date.now()
        const optimistic: KanbanIssue = {
          ...current,
          ...(input.title !== undefined ? { title: input.title } : {}),
          ...(input.description !== undefined ? { description: input.description } : {}),
          status: nextStatus,
          ...(input.priority !== undefined ? { priority: input.priority } : {}),
          ...(input.projectCwd !== undefined ? { projectCwd: input.projectCwd } : {}),
          ...(input.labels !== undefined ? { labels: [...input.labels] } : {}),
          ...(input.sortOrder !== undefined ? { sortOrder: input.sortOrder } : {}),
          updatedAt: now,
          completedAt:
            nextStatus === 'done'
              ? (current.completedAt ?? now)
              : nextStatus !== current.status
                ? null
                : current.completedAt
        }
        const nextItems = [...previousItems]
        nextItems[idx] = optimistic
        set({ items: nextItems })
      }
    }

    try {
      const { issue, snapshot } = await api.kanban.update(input)
      get().applySnapshot(snapshot)
      return issue
    } catch (error) {
      if (get().revision === baseRevision) {
        set({ items: previousItems })
      }
      throw error
    }
  },

  deleteIssue: async (number) => {
    const snapshot = await api.kanban.delete(number)
    get().applySnapshot(snapshot)
    const { dialog, deleteConfirmNumber } = get()
    if (
      (dialog?.mode === 'edit' && dialog.number === number) ||
      deleteConfirmNumber === number
    ) {
      set({
        ...(dialog?.mode === 'edit' && dialog.number === number ? { dialog: null } : {}),
        ...(deleteConfirmNumber === number ? { deleteConfirmNumber: null } : {})
      })
    }
  },

  copyIssue: async (number) => {
    return api.kanban.copyIssue(number)
  }
}))
