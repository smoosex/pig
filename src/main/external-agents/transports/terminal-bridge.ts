/**
 * Isolated PTY bridge for external CLI agent terminal views. Reuses Pig's compiled
 * `pty-host-worker.js` utility process with `history: null` so external agent TUIs never pollute
 * regular shell restart history or expose themselves to Pi's `terminal_*` tools.
 */
import type { PtyHostMessage, PtyHostRequest } from '../../../shared/terminal'
import type { PtyHostProcess } from '../../features/terminal/host'
import { prepareExternalPtyCommand } from '../binary'
import type { ExternalAgentTerminalLaunchSpec } from '../types'

export interface ExternalTerminalCallbacks {
  onOutput(data: string): void
  onExit(exitCode: number, signal: number | null): void
  onFailed(message: string): void
}

interface ManagedPty {
  callbacks: ExternalTerminalCallbacks
  exited: boolean
  closing: boolean
  spawn?: { resolve(): void; reject(error: Error): void }
  exitWaiters: Array<() => void>
}

export class ExternalTerminalBridge {
  private worker: PtyHostProcess | null = null
  private readonly ptys = new Map<string, ManagedPty>()
  private shutdownPromise?: Promise<void>
  private shutdownResult?: { resolve(): void; reject(error: Error): void }

  constructor(private readonly fork: () => PtyHostProcess) {}

  spawn(
    tabId: string,
    spec: ExternalAgentTerminalLaunchSpec,
    cwd: string,
    cols: number,
    rows: number,
    callbacks: ExternalTerminalCallbacks
  ): Promise<void> {
    if (this.shutdownPromise) return Promise.reject(new Error('External agent terminal host is shutting down'))
    if (this.ptys.has(tabId)) return Promise.reject(new Error('External agent terminal is already running'))
    let prepared: { file: string; args: string[] | string }
    try {
      prepared = prepareExternalPtyCommand(spec.file, spec.args, { env: spec.env })
    } catch (error) {
      return Promise.reject(error instanceof Error ? error : new Error(String(error)))
    }
    const worker = this.ensureWorker()
    return new Promise<void>((resolve, reject) => {
      this.ptys.set(tabId, { callbacks, exited: false, closing: false, spawn: { resolve, reject }, exitWaiters: [] })
      worker.postMessage({
        type: 'spawn',
        id: tabId,
        file: prepared.file,
        args: prepared.args,
        cwd,
        env: spec.env,
        cols,
        rows,
        history: null
      })
    })
  }

  write(tabId: string, data: string, binary?: boolean): void {
    this.postActive(tabId, { type: 'write', id: tabId, data, ...(binary === undefined ? {} : { binary }) })
  }

  resize(tabId: string, cols: number, rows: number): void {
    this.postActive(tabId, { type: 'resize', id: tabId, cols, rows })
  }

  ack(tabId: string, length: number): void {
    this.postActive(tabId, { type: 'ack', id: tabId, length })
  }

  has(tabId: string): boolean {
    return this.ptys.has(tabId)
  }

  /** Closes the PTY via SIGTERM and waits briefly so the external CLI flushes its session state. */
  async close(tabId: string, waitMs = 1_200): Promise<void> {
    const pty = this.ptys.get(tabId)
    if (!pty) return
    pty.closing = true
    pty.spawn?.reject(new Error('External agent terminal closed'))
    pty.spawn = undefined
    this.worker?.postMessage({ type: 'close', id: tabId, history: 'discard', notifyClosed: true, signal: 'SIGTERM' })
    try {
      if (!pty.exited && waitMs > 0) {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, waitMs)
          timer.unref()
          pty.exitWaiters.push(() => { clearTimeout(timer); resolve() })
        })
      }
    } finally {
      if (this.ptys.get(tabId) === pty) this.ptys.delete(tabId)
    }
  }

  shutdown(): Promise<void> {
    if (this.shutdownPromise) return this.shutdownPromise
    this.shutdownPromise = new Promise<void>((resolve, reject) => {
      this.shutdownResult = { resolve, reject }
    })
    if (!this.worker) {
      this.shutdownResult!.resolve()
    } else {
      try {
        for (const id of [...this.ptys.keys()]) {
          this.ptys.delete(id)
          this.worker.postMessage({ type: 'close', id, history: 'discard' })
        }
        this.worker.postMessage({ type: 'shutdown' })
      } catch (error) {
        this.shutdownResult!.reject(error as Error)
      }
    }
    return this.shutdownPromise
  }

  private postActive(tabId: string, message: PtyHostRequest): void {
    const pty = this.ptys.get(tabId)
    if (pty && !pty.exited && this.worker) this.worker.postMessage(message)
  }

  private ensureWorker(): PtyHostProcess {
    if (this.worker) return this.worker
    const worker = this.fork()
    this.worker = worker
    worker.on('message', (message) => this.receive(message))
    worker.on('exit', (code) => {
      if (this.worker !== worker) return
      this.worker = null
      this.shutdownResult?.reject(new Error(`External terminal worker exited with code ${code}`))
      for (const [id, pty] of this.ptys) {
        this.ptys.delete(id)
        pty.exited = true
        for (const waiter of pty.exitWaiters) waiter()
        const msg = `External terminal host exited with code ${code}`
        if (pty.spawn) pty.spawn.reject(new Error(msg))
        else pty.callbacks.onFailed(msg)
      }
    })
    return worker
  }

  private receive(message: PtyHostMessage): void {
    if (message.type === 'shutdown-complete') {
      this.shutdownResult?.resolve()
      return
    }
    if (message.type === 'snapshot-result' || message.type === 'snapshot-failed') return
    const pty = this.ptys.get(message.id)
    if (!pty) return
    switch (message.type) {
      case 'spawned':
        pty.spawn?.resolve()
        pty.spawn = undefined
        break
      case 'spawn-failed':
        pty.spawn?.reject(new Error(message.message))
        pty.spawn = undefined
        this.ptys.delete(message.id)
        break
      case 'output':
        if (!pty.closing) pty.callbacks.onOutput(message.data)
        break
      case 'exit':
      case 'closed':
        pty.exited = true
        this.ptys.delete(message.id)
        for (const waiter of pty.exitWaiters) waiter()
        if (message.type === 'exit' && !pty.closing) pty.callbacks.onExit(message.exitCode, message.signal)
        break
    }
  }
}
