/**
 * Pig-managed local Qwen3-ASR (MLX) engine on Apple Silicon.
 *
 * Isolation & lifecycle:
 * - All runtime artifacts live under `$PIG_DIR/voice/`: Python venv (`venv/`), model weights
 *   (`models/qwen3-asr-0.6b-bf16/`), isolated HuggingFace cache (`hf-cache/`), and worker script.
 * - Uses a resident NDJSON stdio Python worker so the model stays warm in unified memory across
 *   utterances (zero cold start per phrase) and unloads automatically after idle timeout.
 * - Preview transcriptions coalesce to the latest pending chunk so final utterance commits are
 *   never delayed behind stale interim previews.
 */
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { access, mkdir, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import {
  VOICE_QWEN_MODEL_DIR_NAME,
  VOICE_QWEN_MODEL_REPO,
  cleanVoiceTranscript,
  type VoiceInstallStage,
  type VoiceLanguage,
  type VoiceQwenStatus,
  type VoiceTranscribeRequest,
  type VoiceTranscribeResult
} from '../../shared/voice'

const WORKER_IDLE_TIMEOUT_MS = 10 * 60 * 1000
const WORKER_READY_TIMEOUT_MS = 120 * 1000
const TRANSCRIBE_TIMEOUT_MS = 60 * 1000

const QWEN_WORKER_SOURCE = `#!/usr/bin/env python3
import base64
import json
import sys
import time
import mlx.core as mx
import numpy as np
from qwen3_asr_mlx import Qwen3ASR

def emit(obj):
    sys.stdout.write(json.dumps(obj, ensure_ascii=False) + "\\n")
    sys.stdout.flush()

def main():
    if len(sys.argv) < 2:
        emit({"kind": "fatal", "error": "missing model directory argument"})
        sys.exit(2)
    model_dir = sys.argv[1]
    t0 = time.monotonic()
    model = Qwen3ASR.from_pretrained(model_dir)
    model.warm_up()
    emit({"kind": "ready", "loadMs": int((time.monotonic() - t0) * 1000)})

    for raw_line in sys.stdin:
        line = raw_line.strip()
        if not line:
            continue
        try:
            req = json.loads(line)
        except Exception as exc:
            emit({"kind": "error", "error": f"invalid request json: {exc}"})
            continue
        if req.get("cmd") == "quit":
            break
        req_id = req.get("id")
        try:
            pcm_b64 = req.get("pcm16Base64", "")
            raw_bytes = base64.b64decode(pcm_b64) if pcm_b64 else b""
            if len(raw_bytes) < 3200:
                emit({"id": req_id, "text": "", "language": "", "durationMs": 0})
                continue
            samples = np.frombuffer(raw_bytes, dtype=np.int16).astype(np.float32) / 32768.0
            lang = req.get("language")
            lang_hint = None if (not lang or lang == "auto") else str(lang)
            started = time.monotonic()
            result = model.transcribe(samples, language=lang_hint)
            elapsed_ms = int((time.monotonic() - started) * 1000)
            if not req.get("preview"):
                try:
                    mx.clear_cache()
                except Exception:
                    pass
            emit({
                "id": req_id,
                "text": result.text or "",
                "language": result.language or "",
                "durationMs": elapsed_ms,
            })
        except Exception as exc:
            emit({"id": req_id, "error": str(exc)})

    model.close()

if __name__ == "__main__":
    main()
`

const DOWNLOAD_SCRIPT_SOURCE = `import os, sys
from huggingface_hub import snapshot_download

repo_id = sys.argv[1]
local_dir = sys.argv[2]
print(f"Downloading {repo_id}...", flush=True)
snapshot_download(repo_id=repo_id, local_dir=local_dir)
print("Download complete.", flush=True)
`

interface QueuedRequest {
  id: string
  request: VoiceTranscribeRequest
  resolve: (result: VoiceTranscribeResult) => void
  reject: (error: Error) => void
}

async function isExecutable(filePath: string): Promise<boolean> {
  try {
    await access(filePath)
    return true
  } catch {
    return false
  }
}

export function findUvBinary(): string | null {
  const pathDirs = (process.env.PATH ?? '').split(':').filter(Boolean)
  const candidates = [
    ...pathDirs.map((dir) => join(dir, 'uv')),
    '/opt/homebrew/bin/uv',
    '/usr/local/bin/uv',
    join(homedir(), '.local/bin/uv'),
    join(homedir(), '.cargo/bin/uv')
  ]
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate
  }
  return null
}

async function dirSizeBytes(targetDir: string): Promise<number> {
  let total = 0
  try {
    const entries = await readdir(targetDir, { withFileTypes: true })
    for (const entry of entries) {
      const full = join(targetDir, entry.name)
      if (entry.isDirectory()) {
        total += await dirSizeBytes(full)
      } else if (entry.isFile()) {
        const st = await stat(full).catch(() => null)
        if (st) total += st.size
      }
    }
  } catch {
    return 0
  }
  return total
}

function summarizeLine(chunk: Buffer): string | null {
  const lines = chunk
    .toString('utf8')
    .split(/\r?\n|\r/)
    .map((line) => line.trim())
    .filter(Boolean)
  return lines.at(-1) ?? null
}

export class QwenVoiceEngine {
  private readonly baseDir: string
  private readonly venvDir: string
  private readonly pythonPath: string
  private readonly modelDir: string
  private readonly hfCacheDir: string
  private readonly workerScriptPath: string
  private readonly onStatusChange: () => void

  private installing = false
  private installStage: VoiceInstallStage | null = null
  private installMessage: string | null = null
  private installError: string | null = null
  private installCancelled = false
  private installChild: ChildProcessWithoutNullStreams | null = null

  private worker: ChildProcessWithoutNullStreams | null = null
  private workerReady = false
  private workerStartPromise: Promise<void> | null = null
  private idleTimer: ReturnType<typeof setTimeout> | null = null
  private inFlight: {
    id: string
    resolve: (result: VoiceTranscribeResult) => void
    reject: (error: Error) => void
    timer: ReturnType<typeof setTimeout>
  } | null = null
  private pendingQueue: QueuedRequest[] = []
  private cachedDiskBytes: number | null = null

  constructor(baseDir: string, onStatusChange: () => void) {
    this.baseDir = baseDir
    this.venvDir = join(baseDir, 'venv')
    this.pythonPath = join(this.venvDir, 'bin', 'python')
    this.modelDir = join(baseDir, 'models', VOICE_QWEN_MODEL_DIR_NAME)
    this.hfCacheDir = join(baseDir, 'hf-cache')
    this.workerScriptPath = join(baseDir, 'qwen_worker.py')
    this.onStatusChange = onStatusChange
  }

  async isInstalled(): Promise<boolean> {
    const [hasPython, hasConfig, hasWeights] = await Promise.all([
      isExecutable(this.pythonPath),
      isExecutable(join(this.modelDir, 'config.json')),
      isExecutable(join(this.modelDir, 'model.safetensors'))
    ])
    return hasPython && hasConfig && hasWeights
  }

  async getStatus(): Promise<VoiceQwenStatus> {
    const installed = await this.isInstalled()
    if (installed && this.cachedDiskBytes === null) {
      const [modelBytes, venvBytes] = await Promise.all([
        dirSizeBytes(this.modelDir),
        dirSizeBytes(this.venvDir)
      ])
      this.cachedDiskBytes = modelBytes + venvBytes
    } else if (!installed) {
      this.cachedDiskBytes = null
    }
    return {
      installed,
      uvFound: findUvBinary() !== null,
      installing: this.installing,
      stage: this.installStage,
      message: this.installMessage,
      error: this.installError,
      workerReady: this.workerReady,
      workerStarting: this.workerStartPromise !== null && !this.workerReady,
      diskBytes: this.cachedDiskBytes
    }
  }

  async install(): Promise<void> {
    if (this.installing) return
    if (process.platform !== 'darwin' || process.arch !== 'arm64') {
      throw new Error('Qwen3-ASR (MLX) requires macOS on Apple Silicon')
    }
    const uv = findUvBinary()
    if (!uv) {
      throw new Error('uv was not found. Install uv first (brew install uv) or switch to Apple Native voice.')
    }

    this.installing = true
    this.installCancelled = false
    this.installError = null
    this.installStage = 'venv'
    this.installMessage = 'Preparing Python environment...'
    this.onStatusChange()

    try {
      await mkdir(this.baseDir, { recursive: true, mode: 0o700 })
      await mkdir(this.hfCacheDir, { recursive: true, mode: 0o700 })
      await mkdir(join(this.baseDir, 'models'), { recursive: true, mode: 0o700 })

      if (!(await isExecutable(this.pythonPath))) {
        try {
          await this.runInstallStep(uv, ['venv', '--python', '3.12', this.venvDir])
        } catch (error) {
          if (this.installCancelled) throw error
          await this.runInstallStep(uv, ['venv', this.venvDir])
        }
      }

      if (this.installCancelled) throw new Error('Installation cancelled')

      this.installStage = 'packages'
      this.installMessage = 'Installing qwen3-asr-mlx...'
      this.onStatusChange()
      await this.runInstallStep(uv, [
        'pip',
        'install',
        '--python',
        this.pythonPath,
        'qwen3-asr-mlx>=0.3.0',
        'tokenizers>=0.23.0,<1.0.0'
      ])

      if (this.installCancelled) throw new Error('Installation cancelled')

      this.installStage = 'model'
      this.installMessage = `Downloading ${VOICE_QWEN_MODEL_REPO}...`
      this.onStatusChange()
      await this.runInstallStep(
        this.pythonPath,
        ['-c', DOWNLOAD_SCRIPT_SOURCE, VOICE_QWEN_MODEL_REPO, this.modelDir],
        {
          HF_HOME: this.hfCacheDir,
          HF_HUB_DISABLE_TELEMETRY: '1'
        }
      )

      if (!(await this.isInstalled())) {
        throw new Error('Model files incomplete after download')
      }

      await writeFile(this.workerScriptPath, QWEN_WORKER_SOURCE, 'utf8')
      this.cachedDiskBytes = null
      this.installStage = null
      this.installMessage = null
      this.installError = null
    } catch (error) {
      if (this.installCancelled) {
        this.installError = null
      } else {
        this.installError = error instanceof Error ? error.message : String(error)
      }
      this.installStage = null
      this.installMessage = null
      throw error
    } finally {
      this.installing = false
      this.installChild = null
      this.onStatusChange()
    }
  }

  async cancelInstall(): Promise<void> {
    if (!this.installing) return
    this.installCancelled = true
    const child = this.installChild
    if (child && !child.killed) {
      child.kill('SIGTERM')
      setTimeout(() => {
        if (!child.killed) child.kill('SIGKILL')
      }, 1500).unref()
    }
  }

  async remove(): Promise<void> {
    if (this.installing) {
      await this.cancelInstall()
    }
    await this.stopWorker()
    await Promise.all([
      rm(this.modelDir, { recursive: true, force: true }),
      rm(this.hfCacheDir, { recursive: true, force: true }),
      rm(this.venvDir, { recursive: true, force: true }),
      rm(this.workerScriptPath, { force: true })
    ])
    this.cachedDiskBytes = null
    this.installError = null
    this.installStage = null
    this.installMessage = null
    this.onStatusChange()
  }

  async warm(): Promise<void> {
    if (!(await this.isInstalled())) {
      throw new Error('Qwen3-ASR model is not installed yet')
    }
    await this.ensureWorker()
  }

  async transcribe(request: VoiceTranscribeRequest): Promise<VoiceTranscribeResult> {
    if (!(await this.isInstalled())) {
      throw new Error('Qwen3-ASR model is not installed yet')
    }
    await this.ensureWorker()
    this.resetIdleTimer()

    return new Promise<VoiceTranscribeResult>((resolve, reject) => {
      // Drop superseded interim previews so the final utterance never queues behind stale drafts.
      if (request.preview) {
        for (let i = this.pendingQueue.length - 1; i >= 0; i--) {
          if (this.pendingQueue[i].request.preview) {
            const dropped = this.pendingQueue.splice(i, 1)[0]
            dropped.resolve({ text: '', durationMs: 0 })
          }
        }
      }
      this.pendingQueue.push({
        id: randomUUID(),
        request,
        resolve,
        reject
      })
      this.pumpQueue()
    })
  }

  async stopWorker(): Promise<void> {
    this.clearIdleTimer()
    this.failPending(new Error('Voice worker stopped'))
    const child = this.worker
    this.worker = null
    this.workerReady = false
    this.workerStartPromise = null
    if (!child) {
      this.onStatusChange()
      return
    }
    try {
      child.stdin.write(`${JSON.stringify({ cmd: 'quit' })}\n`)
      child.stdin.end()
    } catch {
      // Pipe already closed.
    }
    await new Promise<void>((resolve) => {
      if (child.exitCode !== null || child.killed) {
        resolve()
        return
      }
      const killTimer = setTimeout(() => {
        if (child.exitCode === null) child.kill('SIGKILL')
        resolve()
      }, 1500)
      killTimer.unref()
      child.once('exit', () => {
        clearTimeout(killTimer)
        resolve()
      })
      child.kill('SIGTERM')
    })
    this.onStatusChange()
  }

  private async ensureWorker(): Promise<void> {
    if (this.worker && this.workerReady) return
    if (this.workerStartPromise) return this.workerStartPromise

    this.workerStartPromise = this.spawnWorker().finally(() => {
      if (!this.workerReady) {
        this.workerStartPromise = null
      }
      this.onStatusChange()
    })
    this.onStatusChange()
    return this.workerStartPromise
  }

  private async spawnWorker(): Promise<void> {
    await writeFile(this.workerScriptPath, QWEN_WORKER_SOURCE, 'utf8')
    const child = spawn(this.pythonPath, ['-u', this.workerScriptPath, this.modelDir], {
      env: {
        ...process.env,
        PYTHONUNBUFFERED: '1',
        HF_HOME: this.hfCacheDir,
        HF_HUB_OFFLINE: '1'
      },
      stdio: ['pipe', 'pipe', 'pipe']
    })
    this.worker = child
    this.workerReady = false

    let stderrTail = ''
    child.stderr.on('data', (chunk: Buffer) => {
      stderrTail = `${stderrTail}${chunk.toString('utf8')}`.slice(-2000)
    })

    const rl = createInterface({ input: child.stdout })

    await new Promise<void>((resolve, reject) => {
      let settled = false
      const readyTimer = setTimeout(() => {
        if (settled) return
        settled = true
        child.kill('SIGKILL')
        reject(new Error('Qwen3-ASR worker timed out during startup'))
      }, WORKER_READY_TIMEOUT_MS)
      readyTimer.unref()

      const onLine = (line: string) => {
        const trimmed = line.trim()
        if (!trimmed) return
        let msg: Record<string, unknown>
        try {
          msg = JSON.parse(trimmed) as Record<string, unknown>
        } catch {
          return
        }

        if (!settled && msg.kind === 'ready') {
          settled = true
          clearTimeout(readyTimer)
          this.workerReady = true
          this.resetIdleTimer()
          this.onStatusChange()
          resolve()
          return
        }
        if (!settled && msg.kind === 'fatal') {
          settled = true
          clearTimeout(readyTimer)
          reject(new Error(typeof msg.error === 'string' ? msg.error : 'Qwen3-ASR worker failed'))
          return
        }

        const current = this.inFlight
        if (current && msg.id === current.id) {
          this.inFlight = null
          clearTimeout(current.timer)
          if (typeof msg.error === 'string') {
            current.reject(new Error(msg.error))
          } else {
            const rawText = typeof msg.text === 'string' ? msg.text : ''
            current.resolve({
              text: cleanVoiceTranscript(rawText),
              language: typeof msg.language === 'string' && msg.language ? msg.language : undefined,
              durationMs: typeof msg.durationMs === 'number' ? msg.durationMs : 0
            })
          }
          this.resetIdleTimer()
          this.pumpQueue()
        }
      }

      rl.on('line', onLine)
      child.once('error', (error) => {
        rl.close()
        this.handleWorkerExit(child, error.message)
        if (!settled) {
          settled = true
          clearTimeout(readyTimer)
          reject(error)
        }
      })
      child.once('exit', (code, signal) => {
        rl.close()
        const detail = stderrTail.trim() || `exit=${code ?? 'null'} signal=${signal ?? 'null'}`
        this.handleWorkerExit(child, `Qwen3-ASR worker exited (${detail})`)
        if (!settled) {
          settled = true
          clearTimeout(readyTimer)
          reject(new Error(`Qwen3-ASR worker failed to start: ${detail}`))
        }
      })
    })
  }

  private handleWorkerExit(child: ChildProcessWithoutNullStreams, reason: string): void {
    if (this.worker !== child) return
    this.worker = null
    this.workerReady = false
    this.workerStartPromise = null
    this.clearIdleTimer()
    this.failPending(new Error(reason))
    this.onStatusChange()
  }

  private pumpQueue(): void {
    if (this.inFlight || !this.worker || !this.workerReady) return
    const next = this.pendingQueue.shift()
    if (!next) return

    const timer = setTimeout(() => {
      if (this.inFlight?.id !== next.id) return
      this.inFlight = null
      next.reject(new Error('Qwen3-ASR transcription timed out'))
      void this.stopWorker()
    }, TRANSCRIBE_TIMEOUT_MS)
    timer.unref()

    this.inFlight = {
      id: next.id,
      resolve: next.resolve,
      reject: next.reject,
      timer
    }
    const payload = {
      id: next.id,
      pcm16Base64: next.request.pcm16Base64,
      language: next.request.language as VoiceLanguage,
      preview: Boolean(next.request.preview)
    }
    try {
      this.worker.stdin.write(`${JSON.stringify(payload)}\n`)
    } catch (error) {
      clearTimeout(timer)
      this.inFlight = null
      next.reject(error instanceof Error ? error : new Error(String(error)))
      void this.stopWorker()
    }
  }

  private failPending(error: Error): void {
    if (this.inFlight) {
      clearTimeout(this.inFlight.timer)
      this.inFlight.reject(error)
      this.inFlight = null
    }
    while (this.pendingQueue.length > 0) {
      this.pendingQueue.shift()?.reject(error)
    }
  }

  private resetIdleTimer(): void {
    this.clearIdleTimer()
    this.idleTimer = setTimeout(() => {
      if (!this.inFlight && this.pendingQueue.length === 0) {
        void this.stopWorker()
      }
    }, WORKER_IDLE_TIMEOUT_MS)
    this.idleTimer.unref()
  }

  private clearIdleTimer(): void {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer)
      this.idleTimer = null
    }
  }

  private runInstallStep(
    command: string,
    args: string[],
    extraEnv?: Record<string, string>
  ): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const child = spawn(command, args, {
        env: { ...process.env, ...extraEnv },
        stdio: ['pipe', 'pipe', 'pipe']
      })
      this.installChild = child
      let stderrTail = ''
      let lastUpdateAt = 0

      const updateProgress = (chunk: Buffer) => {
        const line = summarizeLine(chunk)
        if (!line) return
        const now = Date.now()
        if (now - lastUpdateAt >= 250) {
          lastUpdateAt = now
          this.installMessage = line.slice(0, 140)
          this.onStatusChange()
        }
      }

      child.stdout.on('data', updateProgress)
      child.stderr.on('data', (chunk: Buffer) => {
        stderrTail = `${stderrTail}${chunk.toString('utf8')}`.slice(-2000)
        updateProgress(chunk)
      })
      child.once('error', (error) => reject(error))
      child.once('exit', (code, signal) => {
        if (this.installCancelled) {
          reject(new Error('Installation cancelled'))
          return
        }
        if (code === 0) {
          resolve()
          return
        }
        const detail = stderrTail.trim() || `exit=${code ?? 'null'} signal=${signal ?? 'null'}`
        reject(new Error(detail.slice(-400)))
      })
    })
  }
}
