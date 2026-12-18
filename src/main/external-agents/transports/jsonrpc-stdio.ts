/**
 * Minimal, zero-dependency JSON-RPC 2.0 client over NDJSON stdio for external agent subprocesses.
 * Reusable across ACP (`agy`) and future JSON-RPC stdio providers (e.g. `codex app-server`).
 */
import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { StringDecoder } from 'node:string_decoder'
import { resolveWindowsTaskkill } from '../../windows-shell'
import { prepareExternalCommand } from '../binary'

const KILL_GRACE_MS = 1_000
const MAX_STDERR_CHARS = 4_096
const MAX_LINE_CHARS = 16 * 1024 * 1024

export interface JsonRpcError {
  code: number
  message: string
  data?: unknown
}

export class JsonRpcRemoteError extends Error {
  readonly code: number
  readonly data?: unknown

  constructor(error: JsonRpcError) {
    super(error.message || `JSON-RPC error ${error.code}`)
    this.name = 'JsonRpcRemoteError'
    this.code = error.code
    this.data = error.data
  }
}

interface PendingRequest {
  resolve: (value: unknown) => void
  reject: (error: Error) => void
  timer?: NodeJS.Timeout
}

export interface JsonRpcStdioOptions {
  file: string
  args: string[]
  cwd: string
  env: Record<string, string>
  onNotification?: (method: string, params: unknown) => void
  onRequest?: (method: string, params: unknown) => Promise<unknown>
  onExit?: (info: { code: number | null; signal: NodeJS.Signals | null; stderr: string }) => void
}

export class JsonRpcStdioClient {
  private readonly child: ChildProcess
  private readonly stdoutDecoder = new StringDecoder('utf8')
  private readonly pending = new Map<number, PendingRequest>()
  private readonly exitedPromise: Promise<void>
  private stdoutBuffer = ''
  private droppingOversizedLine = false
  private nextId = 1
  private stderrTail = ''
  private closed = false
  private exited = false

  constructor(private readonly options: JsonRpcStdioOptions) {
    const prepared = prepareExternalCommand(options.file, options.args, { env: options.env })
    this.child = spawn(prepared.file, prepared.args, {
      cwd: options.cwd,
      env: options.env,
      stdio: ['pipe', 'pipe', 'pipe'],
      detached: process.platform !== 'win32',
      windowsHide: true,
      ...(prepared.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {})
    })

    let resolveExited!: () => void
    this.exitedPromise = new Promise<void>((resolve) => { resolveExited = resolve })

    this.child.stdout?.on('data', (chunk: Buffer) => {
      this.consumeStdout(this.stdoutDecoder.write(chunk))
    })
    this.child.stdout?.on('end', () => {
      this.consumeStdout(this.stdoutDecoder.end())
      if (!this.droppingOversizedLine) {
        const trimmed = this.stdoutBuffer.trim()
        if (trimmed) this.handleLine(trimmed)
      }
      this.stdoutBuffer = ''
      this.droppingOversizedLine = false
    })

    this.child.stderr?.on('data', (chunk: Buffer) => {
      this.stderrTail = (this.stderrTail + chunk.toString('utf8')).slice(-MAX_STDERR_CHARS)
    })

    this.child.on('error', (error: Error) => this.failPending(error))
    this.child.on('exit', (code, signal) => {
      this.exited = true
      const detail = this.stderrTail.trim().split(/\r?\n/).slice(-3).join(' ')
      const reason = new Error(
        detail
          ? `External agent exited (${code ?? signal ?? 'unknown'}): ${detail}`
          : `External agent process exited (${code ?? signal ?? 'unknown'})`
      )
      this.failPending(reason)
      resolveExited()
      if (!this.closed) this.options.onExit?.({ code, signal, stderr: this.stderrTail })
    })
  }

  get isAlive(): boolean {
    return !this.closed && !this.exited
  }

  request<T = unknown>(method: string, params?: unknown, timeoutMs?: number): Promise<T> {
    if (!this.isAlive) return Promise.reject(new Error('External agent connection is closed'))
    const id = this.nextId++
    return new Promise<T>((resolve, reject) => {
      const entry: PendingRequest = { resolve: resolve as (value: unknown) => void, reject }
      if (timeoutMs && timeoutMs > 0) {
        entry.timer = setTimeout(() => {
          this.pending.delete(id)
          reject(new Error(`External agent request timed out: ${method}`))
        }, timeoutMs)
      }
      this.pending.set(id, entry)
      this.writeMessage({ jsonrpc: '2.0', id, method, ...(params === undefined ? {} : { params }) }, (err) => {
        if (!err) return
        if (entry.timer) clearTimeout(entry.timer)
        this.pending.delete(id)
        reject(err)
      })
    })
  }

  notify(method: string, params?: unknown): void {
    if (this.isAlive) this.writeMessage({ jsonrpc: '2.0', method, ...(params === undefined ? {} : { params }) })
  }

  async close(): Promise<void> {
    if (this.closed) return this.exitedPromise
    this.closed = true
    this.failPending(new Error('External agent connection closed'))
    this.stdoutBuffer = ''
    this.droppingOversizedLine = false
    if (this.exited) return
    try { this.child.stdin?.end() } catch { /* ignore */ }
    this.signalTree('SIGTERM')
    const forceTimer = setTimeout(() => {
      if (!this.exited) this.signalTree('SIGKILL')
    }, KILL_GRACE_MS)
    forceTimer.unref()
    await this.exitedPromise
    clearTimeout(forceTimer)
  }

  private signalTree(signal: NodeJS.Signals): void {
    const pid = this.child.pid
    if (!pid) return
    if (process.platform === 'win32') {
      // `child.kill` on Windows only stops the direct child (leaving cmd.exe/MCP grandchildren alive);
      // `taskkill /T /F` tears down the whole process tree, falling back to `child.kill()` on error or timeout.
      if (signal === 'SIGTERM') {
        execFile(resolveWindowsTaskkill(), ['/pid', String(pid), '/T', '/F'], { windowsHide: true }, (error) => {
          if (error && !this.exited) {
            try { this.child.kill() } catch { /* already gone */ }
          }
        })
      } else if (!this.exited) {
        try { this.child.kill() } catch { /* already gone */ }
      }
      return
    }
    try {
      process.kill(-pid, signal)
    } catch { /* already gone */ }
  }

  private writeMessage(message: Record<string, unknown>, onError?: (err: Error) => void): void {
    const stdin = this.child.stdin
    if (!stdin || stdin.destroyed) {
      onError?.(new Error('External agent stdin is closed'))
      return
    }
    try {
      stdin.write(`${JSON.stringify(message)}\n`, 'utf8', (err) => { if (err) onError?.(err) })
    } catch (error) {
      onError?.(error instanceof Error ? error : new Error(String(error)))
    }
  }

  private consumeStdout(text: string): void {
    if (!text) return
    let start = 0
    while (start < text.length) {
      const nl = text.indexOf('\n', start)
      if (nl === -1) {
        if (!this.droppingOversizedLine) {
          if (this.stdoutBuffer.length + (text.length - start) > MAX_LINE_CHARS) {
            this.stdoutBuffer = ''
            this.droppingOversizedLine = true
            console.warn(`[ExternalAgent] Dropped oversized JSON-RPC line (>${MAX_LINE_CHARS} chars)`)
          } else {
            this.stdoutBuffer += text.slice(start)
          }
        }
        return
      }
      if (this.droppingOversizedLine) {
        this.droppingOversizedLine = false
        this.stdoutBuffer = ''
      } else {
        const segment = text.slice(start, nl)
        if (this.stdoutBuffer.length + segment.length > MAX_LINE_CHARS) {
          this.stdoutBuffer = ''
          console.warn(`[ExternalAgent] Dropped oversized JSON-RPC line (>${MAX_LINE_CHARS} chars)`)
        } else {
          const line = (this.stdoutBuffer + segment).trim()
          this.stdoutBuffer = ''
          if (line) this.handleLine(line)
        }
      }
      start = nl + 1
    }
  }

  private handleLine(line: string): void {
    let parsed: Record<string, unknown>
    try {
      const value = JSON.parse(line)
      if (!value || typeof value !== 'object') return
      parsed = value as Record<string, unknown>
    } catch {
      return
    }

    const hasId = parsed.id !== undefined && parsed.id !== null
    const method = typeof parsed.method === 'string' ? parsed.method : null

    if (hasId && !method) {
      const id = typeof parsed.id === 'number' ? parsed.id : Number(parsed.id)
      const pending = this.pending.get(id)
      if (!pending) return
      this.pending.delete(id)
      if (pending.timer) clearTimeout(pending.timer)
      if (parsed.error && typeof parsed.error === 'object') {
        const err = parsed.error as Partial<JsonRpcError>
        pending.reject(new JsonRpcRemoteError({
          code: typeof err.code === 'number' ? err.code : -32603,
          message: typeof err.message === 'string' ? err.message : 'Unknown JSON-RPC error',
          data: err.data
        }))
      } else {
        pending.resolve(parsed.result)
      }
      return
    }

    if (method && !hasId) {
      this.options.onNotification?.(method, parsed.params)
      return
    }

    if (method && hasId) {
      const id = parsed.id
      if (!this.options.onRequest) {
        this.writeMessage({ jsonrpc: '2.0', id, error: { code: -32601, message: `Method not implemented: ${method}` } })
        return
      }
      void this.options.onRequest(method, parsed.params).then(
        (result) => { if (this.isAlive) this.writeMessage({ jsonrpc: '2.0', id, result: result ?? {} }) },
        (error: unknown) => {
          if (this.isAlive) {
            this.writeMessage({
              jsonrpc: '2.0',
              id,
              error: { code: -32000, message: error instanceof Error ? error.message : String(error) }
            })
          }
        }
      )
    }
  }

  private failPending(error: Error): void {
    for (const [id, entry] of this.pending) {
      this.pending.delete(id)
      if (entry.timer) clearTimeout(entry.timer)
      entry.reject(error)
    }
  }
}
