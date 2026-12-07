/** Binds file tools to srt, so a symlink switched after the UI check cannot escape filesystem policy. */
import { spawn, type ChildProcessByStdio } from 'node:child_process'
import { resolve } from 'node:path'
import type { Readable, Writable } from 'node:stream'
import { fileURLToPath } from 'node:url'
import { getAgentDir, withFileMutationQueue, type createReadToolDefinition } from '@earendil-works/pi-coding-agent'
import {
  onSandboxShutdown,
  sandboxCommand,
  sandboxFilesystemFingerprint,
  type SandboxedCommand,
  type SandboxRequest
} from './service'
import { sandboxEnvironment } from './environment'

type Result = Awaited<ReturnType<ReturnType<typeof createReadToolDefinition>['execute']>>
type WorkerChild = ChildProcessByStdio<Writable, Readable, Readable>

const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`
const MAX_RESULT_BYTES = 64 * 1024 * 1024
const IDLE_TTL_MS = 30_000
const MAX_IDLE_PER_KEY = 2
const MAX_TOTAL_IDLE = 6

interface PooledWorker {
  key: string
  child: WorkerChild
  wrapped: SandboxedCommand
  stderr: Buffer[]
  stderrBytes: number
  closed: boolean
  idleTimer?: ReturnType<typeof setTimeout>
  activeReject?: (error: Error) => void
}

const idlePool = new Map<string, PooledWorker[]>()
const allWorkers = new Set<PooledWorker>()
let nextRequestId = 1

function killProcessGroup(child: WorkerChild): void {
  if (!child.pid) return
  try {
    process.kill(-child.pid, 'SIGKILL')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ESRCH') child.kill('SIGKILL')
  }
}

function destroyWorker(worker: PooledWorker, reason?: Error): void {
  if (worker.idleTimer) {
    clearTimeout(worker.idleTimer)
    worker.idleTimer = undefined
  }
  const bucket = idlePool.get(worker.key)
  if (bucket) {
    const idx = bucket.indexOf(worker)
    if (idx >= 0) bucket.splice(idx, 1)
    if (bucket.length === 0) idlePool.delete(worker.key)
  }
  if (!allWorkers.delete(worker) && worker.closed) return
  worker.closed = true
  const rejectActive = worker.activeReject
  worker.activeReject = undefined
  killProcessGroup(worker.child)
  try {
    worker.wrapped.finish()
  } catch {
    // Best-effort cleanup during teardown.
  }
  if (reason && rejectActive) rejectActive(reason)
}

function totalIdleCount(): number {
  let count = 0
  for (const list of idlePool.values()) count += list.length
  return count
}

function parkWorker(worker: PooledWorker): void {
  if (worker.closed || worker.child.exitCode !== null || worker.child.killed) {
    destroyWorker(worker)
    return
  }
  const bucket = idlePool.get(worker.key) ?? []
  if (bucket.length >= MAX_IDLE_PER_KEY) {
    destroyWorker(worker)
    return
  }
  while (totalIdleCount() >= MAX_TOTAL_IDLE) {
    const oldestKey = idlePool.keys().next().value
    if (oldestKey === undefined) break
    const oldestList = idlePool.get(oldestKey)!
    const evicted = oldestList.shift()
    if (oldestList.length === 0) idlePool.delete(oldestKey)
    if (evicted) destroyWorker(evicted)
  }
  worker.child.stdout.pause()
  worker.child.stderr.pause()
  worker.child.unref()
  ;(worker.child.stdin as unknown as { unref?: () => void }).unref?.()
  ;(worker.child.stdout as unknown as { unref?: () => void }).unref?.()
  ;(worker.child.stderr as unknown as { unref?: () => void }).unref?.()
  worker.idleTimer = setTimeout(() => destroyWorker(worker), IDLE_TTL_MS)
  worker.idleTimer.unref?.()
  bucket.push(worker)
  idlePool.set(worker.key, bucket)
}

onSandboxShutdown(() => {
  for (const worker of [...allWorkers]) destroyWorker(worker, new Error('Sandbox shut down'))
  idlePool.clear()
})

export function executeFileTool(
  name: string,
  params: Record<string, unknown>,
  request: SandboxRequest,
  guard?: { check(): void; dispose(): void }
): Promise<Result> {
  // The worker's queue is process-local. Hold Pi's host queue too so sibling edits/writes retain the
  // same serialization as before sandboxing (and serialize with ordinary full-access file tools).
  return name === 'write' || name === 'edit'
    ? withFileMutationQueue(params.path as string, () => runFileTool(name, params, request, guard))
    : runFileTool(name, params, request, guard)
}

function workerPath(): string {
  return fileURLToPath(new URL(import.meta.url.endsWith('.ts') ? './file-worker.ts' : './file-worker.js', import.meta.url))
}

async function acquirePooledWorker(
  key: string,
  env: NodeJS.ProcessEnv,
  request: SandboxRequest
): Promise<PooledWorker> {
  const bucket = idlePool.get(key)
  while (bucket && bucket.length > 0) {
    const candidate = bucket.pop()!
    if (bucket.length === 0) idlePool.delete(key)
    if (candidate.idleTimer) {
      clearTimeout(candidate.idleTimer)
      candidate.idleTimer = undefined
    }
    if (!candidate.closed && candidate.child.exitCode === null && !candidate.child.killed) {
      return candidate
    }
    destroyWorker(candidate)
  }

  const script = workerPath()
  const wrapped = await sandboxCommand(`${quote(process.execPath)} ${quote(script)} --daemon`, {
    ...request,
    shell: '/bin/sh'
  })
  try {
    request.signal?.throwIfAborted()
    const child = spawn('/bin/sh', ['-c', wrapped.command], {
      cwd: request.workspace.cwd,
      detached: true,
      env: { ...env, ELECTRON_RUN_AS_NODE: '1' },
      stdio: ['pipe', 'pipe', 'pipe']
    })
    const worker: PooledWorker = {
      key,
      child,
      wrapped,
      stderr: [],
      stderrBytes: 0,
      closed: false
    }
    allWorkers.add(worker)
    child.stderr.on('data', (chunk: Buffer) => {
      if (worker.stderrBytes < 16_384) {
        worker.stderr.push(chunk)
        worker.stderrBytes += chunk.length
      }
    })
    child.stdin.on('error', () => {
      // Handled by close/error path on active request.
    })
    child.once('error', (error) => {
      destroyWorker(worker, error instanceof Error ? error : new Error(String(error)))
    })
    child.once('close', (code) => {
      const detail = Buffer.concat(worker.stderr).toString().trim() || `exit ${code}`
      destroyWorker(worker, new Error(detail))
    })
    return worker
  } catch (error) {
    wrapped.finish()
    throw error
  }
}

async function runPooledFileTool(
  name: string,
  params: Record<string, unknown>,
  request: SandboxRequest,
  guard?: { check(): void; dispose(): void }
): Promise<Result> {
  request.signal?.throwIfAborted()
  guard?.check()
  const agentDir = resolve(getAgentDir())
  const childEnv = sandboxEnvironment()
  const fsKey = sandboxFilesystemFingerprint(request.mode, request.workspace, request.policyEnv)
  const key = JSON.stringify([request.mode, request.workspace.cwd, agentDir, childEnv, fsKey])

  const worker = await acquirePooledWorker(key, childEnv, request)
  request.signal?.throwIfAborted()
  try {
    guard?.check()
  } catch (error) {
    parkWorker(worker)
    throw error
  }
  guard?.dispose()

  worker.stderr.length = 0
  worker.stderrBytes = 0
  ;(worker.child as unknown as { ref?: () => void }).ref?.()
  ;(worker.child.stdout as unknown as { ref?: () => void }).ref?.()
  ;(worker.child.stderr as unknown as { ref?: () => void }).ref?.()
  worker.child.stdout.resume()
  worker.child.stderr.resume()

  const reqId = nextRequestId++
  return await new Promise<Result>((resolveResult, reject) => {
    const chunks: Buffer[] = []
    let bytes = 0
    let settled = false

    const cleanupListeners = () => {
      worker.child.stdout.off('data', onData)
      request.signal?.removeEventListener('abort', onAbort)
      worker.activeReject = undefined
    }

    const failAndDestroy = (error: Error) => {
      if (settled) return
      settled = true
      cleanupListeners()
      destroyWorker(worker)
      reject(error)
    }

    const onAbort = () => failAndDestroy(new Error('File operation aborted'))

    const onData = (chunk: Buffer) => {
      bytes += chunk.length
      if (bytes > MAX_RESULT_BYTES) {
        failAndDestroy(new Error('Sandboxed file result exceeds 64 MiB'))
        return
      }
      const nl = chunk.indexOf(0x0a)
      if (nl < 0) {
        chunks.push(chunk)
        return
      }
      chunks.push(chunk.subarray(0, nl))
      settled = true
      cleanupListeners()
      const line = Buffer.concat(chunks).toString('utf8')
      let parsed: { id?: number; ok?: boolean; result?: Result; error?: string }
      try {
        parsed = JSON.parse(line)
      } catch (error) {
        destroyWorker(worker)
        reject(error)
        return
      }
      if (parsed.id !== reqId) {
        destroyWorker(worker)
        reject(new Error('Invalid sandboxed file result'))
        return
      }
      parkWorker(worker)
      if (!parsed.ok) {
        reject(new Error(`Sandboxed ${name} failed: ${parsed.error || 'worker error'}`))
        return
      }
      if (!parsed.result || !Array.isArray(parsed.result.content)) {
        reject(new Error('Invalid sandboxed file result'))
        return
      }
      resolveResult(parsed.result)
    }

    worker.activeReject = (error) => {
      if (settled) return
      settled = true
      cleanupListeners()
      reject(new Error(`Sandboxed ${name} failed: ${error.message}`))
    }

    worker.child.stdout.on('data', onData)
    request.signal?.addEventListener('abort', onAbort, { once: true })
    if (request.signal?.aborted) {
      onAbort()
      return
    }
    worker.child.stdin.write(
      `${JSON.stringify({ id: reqId, name, cwd: request.workspace.cwd, params, runtime: { agentDir } })}\n`,
      (error) => {
        if (error) failAndDestroy(error)
      }
    )
  })
}

async function runSingleShotFileTool(
  name: string,
  params: Record<string, unknown>,
  request: SandboxRequest,
  guard?: { check(): void; dispose(): void }
): Promise<Result> {
  request.signal?.throwIfAborted()
  guard?.check()
  const worker = workerPath()
  const wrapped = await sandboxCommand(`${quote(process.execPath)} ${quote(worker)}`, { ...request, shell: '/bin/sh' })
  try {
    request.signal?.throwIfAborted()
    guard?.check()
    return await new Promise<Result>((resolveResult, reject) => {
      const child = spawn('/bin/sh', ['-c', wrapped.command], {
        cwd: request.workspace.cwd,
        detached: true,
        env: { ...sandboxEnvironment(), ELECTRON_RUN_AS_NODE: '1' },
        stdio: ['pipe', 'pipe', 'pipe']
      })
      guard?.dispose()
      const stdout: Buffer[] = []
      const stderr: Buffer[] = []
      let bytes = 0
      let failure: Error | undefined
      const stop = () => killProcessGroup(child)
      const abort = () => {
        failure = new Error('File operation aborted')
        stop()
      }
      child.stdout.on('data', (chunk: Buffer) => {
        bytes += chunk.length
        if (bytes > MAX_RESULT_BYTES) {
          failure = new Error('Sandboxed file result exceeds 64 MiB')
          stop()
        } else {
          stdout.push(chunk)
        }
      })
      child.stderr.on('data', (chunk: Buffer) => {
        if (stderr.reduce((size, part) => size + part.length, 0) < 16_384) stderr.push(chunk)
      })
      child.once('error', reject)
      child.stdin.on('error', (error) => {
        failure ??= error
      })
      child.once('close', (code) => {
        request.signal?.removeEventListener('abort', abort)
        if (failure || code !== 0) {
          reject(
            failure ?? new Error(`Sandboxed ${name} failed: ${Buffer.concat(stderr).toString().trim() || `exit ${code}`}`)
          )
          return
        }
        try {
          const result = JSON.parse(Buffer.concat(stdout).toString()) as Result
          if (!result || !Array.isArray(result.content)) throw new Error('Invalid sandboxed file result')
          resolveResult(result)
        } catch (error) {
          reject(error)
        }
      })
      request.signal?.addEventListener('abort', abort, { once: true })
      if (request.signal?.aborted) abort()
      child.stdin.end(
        JSON.stringify({ name, cwd: request.workspace.cwd, params, runtime: { agentDir: resolve(getAgentDir()) } })
      )
    })
  } finally {
    wrapped.finish()
  }
}

function runFileTool(
  name: string,
  params: Record<string, unknown>,
  request: SandboxRequest,
  guard?: { check(): void; dispose(): void }
): Promise<Result> {
  // One-off out-of-workspace file grants never enter the shared worker pool.
  if (request.fileGrant) return runSingleShotFileTool(name, params, request, guard)
  return runPooledFileTool(name, params, request, guard)
}
