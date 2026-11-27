/**
 * In-memory file and diff review annotations per worktree.
 *
 * Annotations follow file renames and deletions inside their worktree and stay retained after
 * sending until explicitly deleted/cleared or when the worktree leaves the app.
 */
import { create } from 'zustand'
import type {
  CodeAnnotation,
  CodeAnnotationSide,
  CodeAnnotationSource
} from '../../../shared/code-annotations'
import type { DiffScope } from '../ipc/api'
import { isUnder, renamedPath } from '../lib/worktree-paths'

export interface NewCodeAnnotationInput {
  cwd: string
  path: string
  source: CodeAnnotationSource
  side?: CodeAnnotationSide
  startSide?: CodeAnnotationSide
  startLine: number
  endLine: number
  diffScope?: DiffScope
  snippet: string
  comment: string
}

interface CodeAnnotationsStore {
  byCwd: Record<string, CodeAnnotation[]>
  targetSessionByCwd: Record<string, string | null>
  addAnnotation: (input: NewCodeAnnotationInput) => CodeAnnotation
  updateAnnotation: (cwd: string, id: string, comment: string) => void
  removeAnnotations: (cwd: string, ids: readonly string[]) => void
  clearWorktree: (cwd: string) => void
  setTargetSession: (cwd: string, sessionId: string | null) => void
  /** Updates line numbers when an active file editor shifts annotated lines above/below edits. */
  shiftFileLines: (cwd: string, path: string, lineById: ReadonlyMap<string, number>) => void
  moveDocument: (cwd: string, from: string, to: string) => void
  forgetDocument: (cwd: string, path: string) => void
  forgetWorktree: (cwd: string) => void
}

const EMPTY_LIST: CodeAnnotation[] = []

export function selectWorktreeAnnotations(
  state: Pick<CodeAnnotationsStore, 'byCwd'>,
  cwd: string
): CodeAnnotation[] {
  return state.byCwd[cwd] ?? EMPTY_LIST
}

export const useCodeAnnotationsStore = create<CodeAnnotationsStore>((set) => ({
  byCwd: {},
  targetSessionByCwd: {},

  addAnnotation: (input) => {
    const sameSide = !input.startSide || !input.side || input.startSide === input.side
    const startLine = sameSide ? Math.min(input.startLine, input.endLine) : input.startLine
    const endLine = sameSide ? Math.max(input.startLine, input.endLine) : input.endLine
    const annotation: CodeAnnotation = {
      id: crypto.randomUUID(),
      cwd: input.cwd,
      path: input.path,
      source: input.source,
      ...(input.side ? { side: input.side } : {}),
      ...(input.startSide ? { startSide: input.startSide } : {}),
      startLine,
      endLine,
      ...(input.diffScope ? { diffScope: input.diffScope } : {}),
      snippet: input.snippet,
      comment: input.comment.trim(),
      createdAt: Date.now()
    }
    set((state) => ({
      byCwd: {
        ...state.byCwd,
        [input.cwd]: [...(state.byCwd[input.cwd] ?? []), annotation]
      }
    }))
    return annotation
  },

  updateAnnotation: (cwd, id, comment) =>
    set((state) => {
      const list = state.byCwd[cwd]
      if (!list?.some((item) => item.id === id)) return state
      const trimmed = comment.trim()
      return {
        byCwd: {
          ...state.byCwd,
          [cwd]: list.map((item) => (item.id === id ? { ...item, comment: trimmed } : item))
        }
      }
    }),

  removeAnnotations: (cwd, ids) =>
    set((state) => {
      const list = state.byCwd[cwd]
      if (!list?.length || !ids.length) return state
      const drop = new Set(ids)
      const next = list.filter((item) => !drop.has(item.id))
      if (next.length === list.length) return state
      const byCwd = { ...state.byCwd }
      if (next.length) byCwd[cwd] = next
      else delete byCwd[cwd]
      return { byCwd }
    }),

  clearWorktree: (cwd) =>
    set((state) => {
      if (!(cwd in state.byCwd)) return state
      const byCwd = { ...state.byCwd }
      delete byCwd[cwd]
      return { byCwd }
    }),

  setTargetSession: (cwd, sessionId) =>
    set((state) => {
      if ((state.targetSessionByCwd[cwd] ?? null) === sessionId) return state
      return {
        targetSessionByCwd: { ...state.targetSessionByCwd, [cwd]: sessionId }
      }
    }),

  shiftFileLines: (cwd, path, lineById) =>
    set((state) => {
      const list = state.byCwd[cwd]
      if (!list?.length || lineById.size === 0) return state
      let changed = false
      const next = list.map((item) => {
        if (item.source !== 'file' || item.path !== path) return item
        const nextEnd = lineById.get(item.id)
        if (nextEnd === undefined || nextEnd === item.endLine) return item
        const delta = nextEnd - item.endLine
        const nextStart = Math.max(1, item.startLine + delta)
        changed = true
        return { ...item, startLine: Math.min(nextStart, nextEnd), endLine: nextEnd }
      })
      return changed ? { byCwd: { ...state.byCwd, [cwd]: next } } : state
    }),

  moveDocument: (cwd, from, to) =>
    set((state) => {
      const list = state.byCwd[cwd]
      if (!list?.length) return state
      let changed = false
      const next = list.map((item) => {
        const renamed = renamedPath(item.path, from, to)
        if (renamed === null) return item
        changed = true
        return { ...item, path: renamed }
      })
      return changed ? { byCwd: { ...state.byCwd, [cwd]: next } } : state
    }),

  forgetDocument: (cwd, path) =>
    set((state) => {
      const list = state.byCwd[cwd]
      if (!list?.length) return state
      const next = list.filter((item) => item.path !== path && !isUnder(item.path, path))
      if (next.length === list.length) return state
      const byCwd = { ...state.byCwd }
      if (next.length) byCwd[cwd] = next
      else delete byCwd[cwd]
      return { byCwd }
    }),

  forgetWorktree: (cwd) =>
    set((state) => {
      if (!(cwd in state.byCwd) && !(cwd in state.targetSessionByCwd)) return state
      const byCwd = { ...state.byCwd }
      const targetSessionByCwd = { ...state.targetSessionByCwd }
      delete byCwd[cwd]
      delete targetSessionByCwd[cwd]
      return { byCwd, targetSessionByCwd }
    })
}))
