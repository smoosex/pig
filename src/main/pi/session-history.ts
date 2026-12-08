/** Schedules disk-backed history reads away from the Electron main event loop. */
import { Worker } from 'node:worker_threads'
import { UnsupportedSessionFile, type SessionFileEntry, type SessionFileIndex } from './session-jsonl'
import type { openTail } from './session-source'
import type { SessionEntry } from '@earendil-works/pi-coding-agent'
import type {
  HistoryFileChangesInput,
  HistoryFileChangesRequest,
  HistoryFileChangesResult,
  HistoryFileChangesSource
} from './session-history-file-changes'
import type { DisplayTurn, SessionTokenStats, SessionTreeRow, SessionTreeView, TurnSummary } from '../../shared/api'

interface SessionHistoryOperations {
  tail: { input: { sessionId: string; cwd: string; path: string }; output: ReturnType<typeof openTail> }
  index: { input: { path: string }; output: { index: SessionFileIndex; summary: TurnSummary[] } }
  entry: { input: { path: string; row: SessionFileEntry }; output: SessionEntry | undefined }
  turnWindow: { input: { sessionId: string; path: string; rows: SessionFileEntry[] }; output: DisplayTurn[] }
  turnMessages: { input: { path: string; rows: SessionFileEntry[]; turnId: string }; output: unknown[] }
  treeViews: {
    input: { path: string; rows: SessionFileEntry[]; leafId: string | null; branchIds: string[]; views: SessionTreeView[] }
    output: Partial<Record<SessionTreeView, SessionTreeRow[]>>
  }
  tokenStats: { input: { path: string; rows: SessionFileEntry[] }; output: SessionTokenStats }
  fileChanges: { input: HistoryFileChangesRequest; output: HistoryFileChangesResult }
}

type Operation = keyof SessionHistoryOperations
type Result = SessionHistoryOperations[Operation]['output']
export type HistoryRead = {
  [K in Operation]: { operation: K; input: SessionHistoryOperations[K]['input'] }
}[Operation]
export type HistoryReply =
  | { ok: true; value: Result }
  | { ok: false; cacheMiss: true }
  | { ok: false; unsupported: { path: string; reason: string } }
  | { ok: false; message: string; code?: string }

interface Request {
  read: HistoryRead
  signal?: AbortSignal
  loadFileChangeSource?: () => HistoryFileChangesSource
  resolve(value: Result): void
  reject(error: unknown): void
  dispose(): void
}

class HistoryWorker {
  private worker: Worker | undefined
  private active: Request | undefined
  private queued: Request[] = []

  read<T extends Operation>(
    operation: T,
    input: SessionHistoryOperations[T]['input'],
    signal?: AbortSignal,
    loadFileChangeSource?: () => HistoryFileChangesSource
  ): Promise<SessionHistoryOperations[T]['output']> {
    return new Promise((resolve, reject) => {
      signal?.throwIfAborted()
      const abort = () => {
        const index = this.queued.indexOf(request)
        if (index >= 0) {
          this.queued.splice(index, 1)
          request.dispose()
        }
        reject(signal!.reason)
      }
      const request: Request = {
        read: { operation, input } as HistoryRead,
        signal,
        loadFileChangeSource,
        resolve: (value) => resolve(value as SessionHistoryOperations[T]['output']),
        reject,
        dispose: () => signal?.removeEventListener('abort', abort)
      }
      signal?.addEventListener('abort', abort, { once: true })
      this.queued.push(request)
      this.dispatch()
    })
  }

  prewarm(): void {
    this.getWorker()
  }

  private getWorker(): Worker {
    if (this.worker) return this.worker
    const url = new URL(import.meta.url.endsWith('.ts') ? './session-history-worker.ts' : './session-history-worker.js', import.meta.url)
    const worker = new Worker(url)
    this.worker = worker
    worker.on('message', (reply: HistoryReply) => {
      if (this.worker !== worker || !this.active) return
      const request = this.active
      if ('cacheMiss' in reply && !request.signal?.aborted) {
        const { read, loadFileChangeSource } = request
        try {
          if (read.operation !== 'fileChanges' || !loadFileChangeSource) throw new Error('Unexpected history cache miss')
          // Keep the queue slot through the retry, so the next detail read can hit the new cache.
          request.loadFileChangeSource = undefined
          worker.postMessage({ operation: read.operation, input: { ...read.input, source: loadFileChangeSource() } })
          return
        } catch (error) {
          request.reject(error)
        }
      }
      this.active = undefined
      request.dispose()
      if (!request.signal?.aborted) {
        if (reply.ok) request.resolve(reply.value)
        else if ('unsupported' in reply) request.reject(new UnsupportedSessionFile(reply.unsupported.path, reply.unsupported.reason))
        else if ('message' in reply) {
          request.reject(reply.code ? Object.assign(new Error(reply.message), { code: reply.code }) : new Error(reply.message))
        }
      }
      this.dispatch()
    })
    worker.once('error', (error) => this.fail(worker, error))
    worker.once('exit', (code) => this.fail(worker, new Error(`Session history worker exited (${code})`)))
    worker.unref()
    return worker
  }

  private dispatch(): void {
    if (this.active) return
    const request = this.queued.shift()
    if (!request) {
      this.worker?.unref()
      return
    }
    try {
      const worker = this.getWorker()
      worker.ref()
      this.active = request
      worker.postMessage(request.read)
    } catch (error) {
      this.active = undefined
      request.dispose()
      request.reject(error)
      this.dispatch()
    }
  }

  private fail(worker: Worker, error: unknown): void {
    if (this.worker !== worker) return
    this.worker = undefined
    const requests = [this.active, ...this.queued]
    this.active = undefined
    this.queued = []
    for (const request of requests) {
      request?.dispose()
      request?.reject(error)
    }
  }

  async dispose(): Promise<void> {
    if (!this.worker) return
    const worker = this.worker
    this.fail(worker, new Error('Session history worker shut down'))
    await worker.terminate()
  }
}

// A long index or change summary must not hold up the next session's first page or its images.
const foreground = new HistoryWorker()
const background = new HistoryWorker()

export function prewarmSessionHistory(): void {
  try {
    foreground.prewarm()
    background.prewarm()
  } catch {
    // Opening a session reports worker startup errors to the caller and can retry.
  }
}

export function readSessionHistory<T extends Exclude<Operation, 'fileChanges'>>(operation: T, input: SessionHistoryOperations[T]['input'], signal?: AbortSignal): Promise<SessionHistoryOperations[T]['output']> {
  const lane =
    operation === 'tail' ||
    operation === 'entry' ||
    operation === 'turnWindow' ||
    operation === 'turnMessages' ||
    operation === 'treeViews'
      ? foreground
      : background
  return lane.read(operation, input, signal)
}

export function readSessionFileChanges(
  input: HistoryFileChangesInput,
  loadSource: () => HistoryFileChangesSource,
  signal?: AbortSignal
): Promise<HistoryFileChangesResult> {
  return background.read('fileChanges', input, signal, loadSource)
}

export async function disposeSessionHistory(): Promise<void> {
  await Promise.all([foreground.dispose(), background.dispose()])
}
