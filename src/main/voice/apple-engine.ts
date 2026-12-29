/**
 * Pig-managed native macOS on-device speech recognition helper (`AVAudioEngine` + `SFSpeechRecognizer`).
 *
 * Isolation & TCC responsibility:
 * - Compiled into a minimal background `.app` bundle (`$PIG_DIR/voice/bin/PigVoiceApple.app`,
 *   `LSUIElement = true`) with its own `Info.plist` privacy usage descriptions.
 * - Launched via macOS LaunchServices (`/usr/bin/open -n -g -a`) and connected over a local
 *   `0600` Unix domain socket so the helper owns its own TCC responsible-process chain even
 *   when Pig is launched from a terminal during development.
 * - Keeps `AVAudioEngine` open across utterances and rotates `SFSpeechAudioBufferRecognitionRequest`
 *   on every pause commit or every 50s of idle listening, bypassing Apple's 60-second task cap.
 */
import { spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { chmod, mkdir, readFile, rm, unlink, writeFile } from 'node:fs/promises'
import { createServer, type Server, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  cleanVoiceTranscript,
  type VoiceAppleErrorCode,
  type VoiceAppleStartRequest,
  type VoiceAppleStatus,
  type VoiceEvent,
  type VoiceLanguage
} from '../../shared/voice'

export const APPLE_VOICE_INFO_PLIST = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleExecutable</key>
  <string>pig-voice-apple</string>
  <key>CFBundleIdentifier</key>
  <string>dev.pig.desktop.voice-helper</string>
  <key>CFBundleName</key>
  <string>Pig Voice</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>CFBundleShortVersionString</key>
  <string>1.0</string>
  <key>CFBundleVersion</key>
  <string>1</string>
  <key>LSUIElement</key>
  <true/>
  <key>NSMicrophoneUsageDescription</key>
  <string>Pig uses the microphone for local real-time voice conversation.</string>
  <key>NSSpeechRecognitionUsageDescription</key>
  <string>Pig uses on-device speech recognition for local real-time voice input.</string>
</dict>
</plist>
`

export const APPLE_VOICE_SWIFT_SOURCE = `import Foundation
import Darwin
import AVFoundation
import Speech

struct OutEvent: Encodable {
  let kind: String
  var pid: Int32?
  var deviceName: String?
  var text: String?
  var level: Double?
  var speaking: Bool?
  var pauseProgress: Double?
  var code: String?
  var message: String?
}

struct InCommand: Decodable {
  let cmd: String
  let paused: Bool?
}

final class SocketTransport {
  private let lock = NSLock()
  private let encoder = JSONEncoder()
  private var fd: Int32 = -1

  func connect(socketPath: String) -> Bool {
    let sock = Darwin.socket(AF_UNIX, SOCK_STREAM, 0)
    guard sock >= 0 else { return false }

    var addr = sockaddr_un()
    addr.sun_family = sa_family_t(AF_UNIX)
    let pathBytes = Array(socketPath.utf8)
    let maxLen = MemoryLayout.size(ofValue: addr.sun_path) - 1
    guard pathBytes.count <= maxLen else {
      Darwin.close(sock)
      return false
    }
    withUnsafeMutablePointer(to: &addr.sun_path) { ptr in
      ptr.withMemoryRebound(to: CChar.self, capacity: maxLen + 1) { dst in
        for i in 0..<pathBytes.count {
          dst[i] = CChar(bitPattern: pathBytes[i])
        }
        dst[pathBytes.count] = 0
      }
    }

    let addrLen = socklen_t(MemoryLayout<sockaddr_un>.size)
    let res = withUnsafePointer(to: &addr) { ptr in
      ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) { sockPtr in
        Darwin.connect(sock, sockPtr, addrLen)
      }
    }
    if res != 0 {
      Darwin.close(sock)
      return false
    }
    fd = sock
    return true
  }

  func emit(_ event: OutEvent) {
    lock.lock()
    let currentFd = fd
    lock.unlock()
    guard currentFd >= 0, var data = try? encoder.encode(event) else { return }
    data.append(0x0A)
    lock.lock()
    defer { lock.unlock() }
    guard fd >= 0 else { return }
    data.withUnsafeBytes { rawBuf in
      guard let base = rawBuf.baseAddress else { return }
      var written = 0
      while written < rawBuf.count {
        let n = Darwin.write(fd, base.advanced(by: written), rawBuf.count - written)
        if n <= 0 { break }
        written += n
      }
    }
  }

  func startReading(onCommand: @escaping (InCommand) -> Void, onClosed: @escaping () -> Void) {
    let currentFd = fd
    guard currentFd >= 0 else {
      onClosed()
      return
    }
    DispatchQueue.global(qos: .userInitiated).async {
      let decoder = JSONDecoder()
      var buffer = Data()
      var chunk = [UInt8](repeating: 0, count: 4096)
      while true {
        let n = Darwin.read(currentFd, &chunk, chunk.count)
        if n <= 0 { break }
        buffer.append(contentsOf: chunk[0..<n])
        while let newlineIdx = buffer.firstIndex(of: 0x0A) {
          let lineData = buffer.subdata(in: 0..<newlineIdx)
          buffer.removeSubrange(0...newlineIdx)
          if lineData.isEmpty { continue }
          if let cmd = try? decoder.decode(InCommand.self, from: lineData) {
            onCommand(cmd)
          }
        }
      }
      onClosed()
    }
  }

  func close() {
    lock.lock()
    let currentFd = fd
    fd = -1
    lock.unlock()
    if currentFd >= 0 {
      Darwin.close(currentFd)
    }
  }
}

final class AudioBridge: @unchecked Sendable {
  private let lock = NSLock()
  private var request: SFSpeechAudioBufferRecognitionRequest?
  private var paused = false
  private var latestRms: Double = 0

  func setRequest(_ req: SFSpeechAudioBufferRecognitionRequest?) {
    lock.lock()
    request = req
    lock.unlock()
  }

  func setPaused(_ value: Bool) {
    lock.lock()
    paused = value
    if value { latestRms = 0 }
    lock.unlock()
  }

  func isPaused() -> Bool {
    lock.lock()
    defer { lock.unlock() }
    return paused
  }

  func consumeLevel() -> Double {
    lock.lock()
    let v = latestRms
    lock.unlock()
    return v
  }

  func handleBuffer(_ buffer: AVAudioPCMBuffer) {
    var rms: Double = 0
    if let channel = buffer.floatChannelData?[0] {
      let frameLength = Int(buffer.frameLength)
      if frameLength > 0 {
        var sum: Double = 0
        for i in 0..<frameLength {
          let s = Double(channel[i])
          sum += s * s
        }
        rms = sqrt(sum / Double(frameLength))
      }
    }
    // Non-linear gain curve so normal desk-distance speech produces clear waveform movement.
    let boosted = pow(min(1.0, max(0.0, rms * 14.0)), 0.72)
    lock.lock()
    let activePaused = paused
    let activeRequest = request
    latestRms = activePaused ? 0 : boosted
    lock.unlock()
    if !activePaused, let activeRequest {
      activeRequest.append(buffer)
    }
  }
}

final class VoiceSessionController {
  private let localeId: String
  private let pauseSeconds: TimeInterval
  private let parentPid: Int32
  private let transport: SocketTransport
  private let bridge = AudioBridge()
  private let audioEngine = AVAudioEngine()
  private var recognizer: SFSpeechRecognizer?
  private var currentRequest: SFSpeechAudioBufferRecognitionRequest?
  private var currentTask: SFSpeechRecognitionTask?
  private var generation: Int = 0
  private var taskStartedAt: Date = Date()
  private var currentText: String = ""
  private var lastTextUpdateAt: Date?
  private var lastLevelEmitAt: Date = .distantPast
  private var lastParentCheckAt: Date = Date()
  private var tickTimer: Timer?
  private var configObserver: NSObjectProtocol?
  private var consecutiveErrors: Int = 0
  private var stopped = false

  init(localeId: String, pauseMs: Int, parentPid: Int32, transport: SocketTransport) {
    self.localeId = localeId
    self.pauseSeconds = Double(max(600, min(3000, pauseMs))) / 1000.0
    self.parentPid = parentPid
    self.transport = transport
  }

  func start() {
    let defaultMic = AVCaptureDevice.default(for: .audio)?.localizedName
    transport.emit(OutEvent(kind: "hello", pid: getpid(), deviceName: defaultMic))
    transport.startReading(
      onCommand: { [weak self] cmd in
        DispatchQueue.main.async {
          self?.handleCommand(cmd)
        }
      },
      onClosed: { [weak self] in
        DispatchQueue.main.async {
          self?.finishAndExit(0)
        }
      }
    )

    requestPermissions { [weak self] ok in
      DispatchQueue.main.async {
        guard let self, ok else { return }
        self.beginRecognition()
      }
    }
  }

  private func handleCommand(_ cmd: InCommand) {
    guard !stopped else { return }
    switch cmd.cmd {
    case "pause":
      let nextPaused = cmd.paused ?? true
      bridge.setPaused(nextPaused)
      startNewRecognitionTask()
      transport.emit(OutEvent(kind: "partial", text: ""))
    case "commit":
      commitCurrent()
    case "discard":
      discardCurrent()
    case "stop":
      finishAndExit(0)
    default:
      break
    }
  }

  private func requestPermissions(_ done: @escaping (Bool) -> Void) {
    let micStatus = AVCaptureDevice.authorizationStatus(for: .audio)
    let continueSpeech = {
      let speechStatus = SFSpeechRecognizer.authorizationStatus()
      if speechStatus == .authorized {
        done(true)
        return
      }
      if speechStatus == .denied || speechStatus == .restricted {
        self.transport.emit(OutEvent(kind: "error", code: "speech-denied", message: "Speech recognition permission denied in macOS System Settings (Privacy & Security -> Speech Recognition -> Pig Voice)."))
        self.finishAndExit(1)
        done(false)
        return
      }
      SFSpeechRecognizer.requestAuthorization { status in
        if status == .authorized {
          done(true)
        } else {
          self.transport.emit(OutEvent(kind: "error", code: "speech-denied", message: "Speech recognition permission denied in macOS System Settings (Privacy & Security -> Speech Recognition -> Pig Voice)."))
          self.finishAndExit(1)
          done(false)
        }
      }
    }

    if micStatus == .authorized {
      continueSpeech()
      return
    }
    if micStatus == .denied || micStatus == .restricted {
      transport.emit(OutEvent(kind: "error", code: "mic-denied", message: "Microphone permission denied in macOS System Settings (Privacy & Security -> Microphone -> Pig Voice)."))
      finishAndExit(1)
      done(false)
      return
    }
    AVCaptureDevice.requestAccess(for: .audio) { granted in
      if granted {
        continueSpeech()
      } else {
        self.transport.emit(OutEvent(kind: "error", code: "mic-denied", message: "Microphone permission denied in macOS System Settings (Privacy & Security -> Microphone -> Pig Voice)."))
        self.finishAndExit(1)
        done(false)
      }
    }
  }

  private func beginRecognition() {
    guard let rec = SFSpeechRecognizer(locale: Locale(identifier: localeId)) else {
      transport.emit(OutEvent(kind: "error", code: "on-device-unavailable", message: "Speech recognizer unavailable for locale \\(localeId)."))
      finishAndExit(1)
      return
    }
    if !rec.supportsOnDeviceRecognition {
      transport.emit(OutEvent(kind: "error", code: "on-device-unavailable", message: "On-device speech recognition is unavailable for \\(localeId). Enable Dictation in macOS Settings or use Qwen3-ASR."))
      finishAndExit(1)
      return
    }
    recognizer = rec

    if !startAudioCapture() {
      return
    }

    configObserver = NotificationCenter.default.addObserver(
      forName: .AVAudioEngineConfigurationChange,
      object: audioEngine,
      queue: .main
    ) { [weak self] _ in
      guard let self, !self.stopped else { return }
      let micName = AVCaptureDevice.default(for: .audio)?.localizedName
      self.transport.emit(OutEvent(kind: "hello", pid: getpid(), deviceName: micName))
      _ = self.startAudioCapture()
      self.startNewRecognitionTask()
    }

    startNewRecognitionTask()

    tickTimer = Timer.scheduledTimer(withTimeInterval: 0.045, repeats: true) { [weak self] _ in
      self?.onTick()
    }
  }

  private func startAudioCapture() -> Bool {
    let inputNode = audioEngine.inputNode
    inputNode.removeTap(onBus: 0)
    if audioEngine.isRunning {
      audioEngine.stop()
    }
    let format = inputNode.outputFormat(forBus: 0)
    guard format.sampleRate > 0 && format.channelCount > 0 else {
      transport.emit(OutEvent(kind: "error", code: "helper-error", message: "No active audio input device found."))
      finishAndExit(1)
      return false
    }

    let bridge = self.bridge
    inputNode.installTap(onBus: 0, bufferSize: 1024, format: nil) { buffer, _ in
      bridge.handleBuffer(buffer)
    }

    do {
      audioEngine.prepare()
      try audioEngine.start()
      return true
    } catch {
      transport.emit(OutEvent(kind: "error", code: "helper-error", message: "Failed to start audio capture: \\(error.localizedDescription)"))
      finishAndExit(1)
      return false
    }
  }

  private func startNewRecognitionTask() {
    guard !stopped, let recognizer else { return }
    generation += 1
    let activeGen = generation

    bridge.setRequest(nil)
    currentRequest?.endAudio()
    currentTask?.cancel()
    currentRequest = nil
    currentTask = nil
    currentText = ""
    lastTextUpdateAt = nil
    taskStartedAt = Date()

    let req = SFSpeechAudioBufferRecognitionRequest()
    req.requiresOnDeviceRecognition = true
    req.shouldReportPartialResults = true
    if #available(macOS 13.0, *) {
      req.addsPunctuation = true
    }
    currentRequest = req
    bridge.setRequest(req)

    currentTask = recognizer.recognitionTask(with: req) { [weak self] result, error in
      DispatchQueue.main.async {
        guard let self, !self.stopped, activeGen == self.generation else { return }
        if let result {
          self.consecutiveErrors = 0
          let text = result.bestTranscription.formattedString.trimmingCharacters(in: .whitespacesAndNewlines)
          if !text.isEmpty && text != self.currentText {
            self.currentText = text
            self.lastTextUpdateAt = Date()
            self.transport.emit(OutEvent(kind: "partial", text: text))
          }
          if result.isFinal {
            self.commitCurrent()
            return
          }
        }
        if let error {
          let nsErr = error as NSError
          // Benign end-of-speech / cancellation codes from SFSpeechRecognizer.
          let benignCodes: Set<Int> = [203, 209, 216, 301, 1110]
          if !self.currentText.isEmpty {
            self.consecutiveErrors = 0
            self.commitCurrent()
          } else if benignCodes.contains(nsErr.code) {
            self.consecutiveErrors = 0
            self.startNewRecognitionTask()
          } else {
            self.consecutiveErrors += 1
            if self.consecutiveErrors >= 3 {
              self.transport.emit(OutEvent(kind: "error", code: "on-device-unavailable", message: "Apple Speech error: \\(nsErr.localizedDescription)"))
              self.finishAndExit(1)
            } else {
              self.startNewRecognitionTask()
            }
          }
        }
      }
    }
  }

  private func onTick() {
    guard !stopped else { return }
    let now = Date()
    if parentPid > 1 && now.timeIntervalSince(lastParentCheckAt) >= 1.0 {
      lastParentCheckAt = now
      if kill(parentPid, 0) != 0 && errno == ESRCH {
        finishAndExit(0)
        return
      }
    }

    let level = bridge.consumeLevel()
    let paused = bridge.isPaused()
    var pauseProgress = 0.0

    if !paused, !currentText.isEmpty, let updatedAt = lastTextUpdateAt {
      let elapsed = now.timeIntervalSince(updatedAt)
      pauseProgress = min(1.0, max(0.0, elapsed / pauseSeconds))
      if elapsed >= pauseSeconds {
        commitCurrent()
        return
      }
    } else if !paused, currentText.isEmpty, now.timeIntervalSince(taskStartedAt) >= 50.0 {
      // Quietly rotate before Apple's 60s task timeout.
      startNewRecognitionTask()
    }

    if now.timeIntervalSince(lastLevelEmitAt) >= 0.05 {
      lastLevelEmitAt = now
      let speaking = !paused && (level > 0.08 || !currentText.isEmpty)
      transport.emit(OutEvent(kind: "level", level: level, speaking: speaking, pauseProgress: pauseProgress))
    }
  }

  private func commitCurrent() {
    let text = currentText.trimmingCharacters(in: .whitespacesAndNewlines)
    startNewRecognitionTask()
    if !text.isEmpty {
      transport.emit(OutEvent(kind: "commit", text: text))
    }
  }

  private func discardCurrent() {
    startNewRecognitionTask()
    transport.emit(OutEvent(kind: "partial", text: ""))
  }

  private func finishAndExit(_ code: Int32) {
    if stopped { return }
    stopped = true
    tickTimer?.invalidate()
    tickTimer = nil
    if let obs = configObserver {
      NotificationCenter.default.removeObserver(obs)
      configObserver = nil
    }
    bridge.setRequest(nil)
    currentRequest?.endAudio()
    currentTask?.cancel()
    audioEngine.inputNode.removeTap(onBus: 0)
    if audioEngine.isRunning {
      audioEngine.stop()
    }
    if code == 0 {
      transport.emit(OutEvent(kind: "stopped"))
    }
    transport.close()
    exit(code)
  }
}

var socketPath = ""
var localeId = "zh-CN"
var pauseMs = 1300
var parentPid: Int32 = 0
let args = CommandLine.arguments
var idx = 1
while idx < args.count {
  if args[idx] == "--socket", idx + 1 < args.count {
    socketPath = args[idx + 1]
    idx += 2
  } else if args[idx] == "--locale", idx + 1 < args.count {
    localeId = args[idx + 1]
    idx += 2
  } else if args[idx] == "--pause-ms", idx + 1 < args.count, let parsed = Int(args[idx + 1]) {
    pauseMs = parsed
    idx += 2
  } else if args[idx] == "--parent-pid", idx + 1 < args.count, let parsed = Int32(args[idx + 1]) {
    parentPid = parsed
    idx += 2
  } else {
    idx += 1
  }
}

guard !socketPath.isEmpty else {
  fputs("missing --socket argument\\n", stderr)
  exit(2)
}

signal(SIGPIPE, SIG_IGN)
let transport = SocketTransport()
guard transport.connect(socketPath: socketPath) else {
  fputs("failed to connect to socket\\n", stderr)
  exit(2)
}

let controller = VoiceSessionController(
  localeId: localeId,
  pauseMs: pauseMs,
  parentPid: parentPid,
  transport: transport
)
controller.start()
RunLoop.main.run()
`

const CONNECT_TIMEOUT_MS = 10_000

export function findSwiftcBinary(): string | null {
  if (process.platform !== 'darwin') return null
  const candidates = ['/usr/bin/swiftc']
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate
  }
  return null
}

function appleLocaleForLanguage(language: VoiceLanguage): string {
  if (language === 'en') return 'en-US'
  return 'zh-CN'
}

function isAppleErrorCode(value: unknown): value is VoiceAppleErrorCode {
  return (
    value === 'mic-denied' ||
    value === 'speech-denied' ||
    value === 'on-device-unavailable' ||
    value === 'helper-error'
  )
}

interface ActiveAppleSession {
  token: string
  server: Server
  socketPath: string
  socket: Socket | null
  helperPid: number | null
  connectTimer: ReturnType<typeof setTimeout> | null
  receivedError: boolean
  receivedStopped: boolean
  stopping: boolean
}

export class AppleVoiceEngine {
  private readonly baseDir: string
  private readonly sourcePath: string
  private readonly binDir: string
  private readonly appBundlePath: string
  private readonly appContentsPath: string
  private readonly appMacOsPath: string
  private readonly appInfoPlistPath: string
  private readonly binaryPath: string
  private readonly hashPath: string
  private readonly onEvent: (event: VoiceEvent) => void
  private readonly onStatusChange: () => void

  private compiling = false
  private compilePromise: Promise<string> | null = null
  private lastError: string | null = null
  private session: ActiveAppleSession | null = null

  constructor(
    baseDir: string,
    onEvent: (event: VoiceEvent) => void,
    onStatusChange: () => void
  ) {
    this.baseDir = baseDir
    this.sourcePath = join(baseDir, 'pig-voice-apple.swift')
    this.binDir = join(baseDir, 'bin')
    this.appBundlePath = join(this.binDir, 'PigVoiceApple.app')
    this.appContentsPath = join(this.appBundlePath, 'Contents')
    this.appMacOsPath = join(this.appContentsPath, 'MacOS')
    this.appInfoPlistPath = join(this.appContentsPath, 'Info.plist')
    this.binaryPath = join(this.appMacOsPath, 'pig-voice-apple')
    this.hashPath = join(this.binDir, 'pig-voice-apple.sha256')
    this.onEvent = onEvent
    this.onStatusChange = onStatusChange
  }

  get isListening(): boolean {
    return this.session !== null
  }

  async isCompiled(): Promise<boolean> {
    if (!existsSync(this.binaryPath) || !existsSync(this.appInfoPlistPath)) return false
    try {
      const savedHash = (await readFile(this.hashPath, 'utf8')).trim()
      return savedHash === this.sourceHash()
    } catch {
      return false
    }
  }

  async getStatus(): Promise<VoiceAppleStatus> {
    const swiftcFound = findSwiftcBinary() !== null
    const helperCompiled = await this.isCompiled()
    return {
      available: process.platform === 'darwin' && (helperCompiled || swiftcFound),
      swiftcFound,
      helperCompiled,
      compiling: this.compiling,
      error: this.lastError
    }
  }

  async ensureCompiled(): Promise<string> {
    if (await this.isCompiled()) return this.appBundlePath
    if (this.compilePromise) return this.compilePromise

    const swiftc = findSwiftcBinary()
    if (!swiftc) {
      throw new Error('Apple Native speech helper requires macOS Command Line Tools (swiftc).')
    }

    this.compiling = true
    this.lastError = null
    this.onStatusChange()

    this.compilePromise = (async () => {
      await mkdir(this.baseDir, { recursive: true, mode: 0o700 })
      await mkdir(this.appMacOsPath, { recursive: true, mode: 0o755 })
      // Clean up legacy bare binary if present from earlier builds.
      await rm(join(this.binDir, 'pig-voice-apple'), { force: true }).catch(() => {})
      await writeFile(this.sourcePath, APPLE_VOICE_SWIFT_SOURCE, 'utf8')
      await writeFile(this.appInfoPlistPath, APPLE_VOICE_INFO_PLIST, 'utf8')

      await new Promise<void>((resolve, reject) => {
        const proc = spawn(
          swiftc,
          [
            '-O',
            this.sourcePath,
            '-o',
            this.binaryPath,
            '-framework',
            'AVFoundation',
            '-framework',
            'Speech'
          ],
          { stdio: ['ignore', 'pipe', 'pipe'] }
        )
        let stderr = ''
        proc.stderr.on('data', (chunk: Buffer) => {
          stderr = `${stderr}${chunk.toString('utf8')}`.slice(-2000)
        })
        proc.once('error', (error) => reject(error))
        proc.once('exit', (code) => {
          if (code === 0) resolve()
          else reject(new Error(stderr.trim() || `swiftc exited with code ${code ?? 'null'}`))
        })
      })

      await new Promise<void>((resolve) => {
        const sign = spawn(
          '/usr/bin/codesign',
          ['--force', '--deep', '--sign', '-', this.appBundlePath],
          { stdio: 'ignore' }
        )
        sign.once('error', () => resolve())
        sign.once('exit', () => resolve())
      })

      await writeFile(this.hashPath, `${this.sourceHash()}\n`, 'utf8')
      return this.appBundlePath
    })()
      .catch((error) => {
        this.lastError = error instanceof Error ? error.message : String(error)
        throw error
      })
      .finally(() => {
        this.compiling = false
        this.compilePromise = null
        this.onStatusChange()
      })

    return this.compilePromise
  }

  async start(input: VoiceAppleStartRequest): Promise<void> {
    if (process.platform !== 'darwin') {
      throw new Error('Apple Native speech recognition is only supported on macOS')
    }
    await this.stop()
    const appPath = await this.ensureCompiled()
    const locale = appleLocaleForLanguage(input.language)
    const socketPath = join(tmpdir(), `pig-voice-${randomUUID().slice(0, 12)}.sock`)
    const token = input.sessionToken

    const server = createServer()
    const active: ActiveAppleSession = {
      token,
      server,
      socketPath,
      socket: null,
      helperPid: null,
      connectTimer: null,
      receivedError: false,
      receivedStopped: false,
      stopping: false
    }
    this.session = active
    this.lastError = null
    this.onStatusChange()

    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(socketPath, () => {
        server.off('error', reject)
        resolve()
      })
    })
    await chmod(socketPath, 0o600).catch(() => {})

    const connected = new Promise<void>((resolve, reject) => {
      let settled = false
      const finishOk = () => {
        if (settled) return
        settled = true
        if (active.connectTimer) {
          clearTimeout(active.connectTimer)
          active.connectTimer = null
        }
        resolve()
      }
      const finishErr = (error: Error) => {
        if (settled) return
        settled = true
        if (active.connectTimer) {
          clearTimeout(active.connectTimer)
          active.connectTimer = null
        }
        reject(error)
      }

      active.connectTimer = setTimeout(() => {
        finishErr(new Error('Timed out waiting for Pig Voice helper to start'))
      }, CONNECT_TIMEOUT_MS)
      active.connectTimer.unref()

      server.once('connection', (socket) => {
        if (this.session !== active || active.stopping) {
          socket.destroy()
          return
        }
        active.socket = socket
        let lineBuffer = ''
        socket.setEncoding('utf8')
        socket.on('data', (chunk: string) => {
          if (this.session !== active) return
          lineBuffer += chunk
          let idx = lineBuffer.indexOf('\n')
          while (idx !== -1) {
            const line = lineBuffer.slice(0, idx).trim()
            lineBuffer = lineBuffer.slice(idx + 1)
            if (line) this.handleHelperLine(active, line, finishOk)
            idx = lineBuffer.indexOf('\n')
          }
        })
        socket.once('close', () => {
          this.handleHelperDisconnected(active)
        })
        socket.once('error', () => {
          this.handleHelperDisconnected(active)
        })
      })

      // Launch through LaunchServices (`open -n -g -a`) so PigVoiceApple.app gets its own
      // TCC responsible-process identity independent of any terminal launching `bun run dev`.
      const launcher = spawn(
        '/usr/bin/open',
        [
          '-n',
          '-g',
          '-a',
          appPath,
          '--args',
          '--socket',
          socketPath,
          '--locale',
          locale,
          '--pause-ms',
          String(Math.round(input.pauseMs)),
          '--parent-pid',
          String(process.pid)
        ],
        { stdio: ['ignore', 'ignore', 'pipe'] }
      )
      let openStderr = ''
      launcher.stderr.on('data', (chunk: Buffer) => {
        openStderr = `${openStderr}${chunk.toString('utf8')}`.slice(-1000)
      })
      launcher.once('error', (error) => finishErr(error))
      launcher.once('exit', (code) => {
        if (code && code !== 0) {
          finishErr(new Error(openStderr.trim() || `Failed to launch Pig Voice helper (code ${code})`))
        }
      })
    })

    try {
      await connected
    } catch (error) {
      await this.stop(token)
      throw error
    }
  }

  private handleHelperLine(
    active: ActiveAppleSession,
    line: string,
    onHello: () => void
  ): void {
    let msg: Record<string, unknown>
    try {
      msg = JSON.parse(line) as Record<string, unknown>
    } catch {
      return
    }
    const token = active.token
    if (msg.kind === 'hello') {
      if (typeof msg.pid === 'number' && Number.isInteger(msg.pid) && msg.pid > 1) {
        active.helperPid = msg.pid
      }
      this.onEvent({
        kind: 'apple-ready',
        sessionToken: token,
        ...(typeof msg.deviceName === 'string' && msg.deviceName.trim()
          ? { deviceName: msg.deviceName.trim() }
          : {})
      })
      onHello()
    } else if (msg.kind === 'partial' && typeof msg.text === 'string') {
      this.onEvent({ kind: 'apple-partial', sessionToken: token, text: msg.text })
    } else if (msg.kind === 'level') {
      this.onEvent({
        kind: 'apple-level',
        sessionToken: token,
        level: typeof msg.level === 'number' ? msg.level : 0,
        speaking: Boolean(msg.speaking),
        pauseProgress: typeof msg.pauseProgress === 'number' ? msg.pauseProgress : 0
      })
    } else if (msg.kind === 'commit' && typeof msg.text === 'string') {
      const cleaned = cleanVoiceTranscript(msg.text)
      if (cleaned) {
        this.onEvent({ kind: 'apple-commit', sessionToken: token, text: cleaned })
      }
    } else if (msg.kind === 'error') {
      active.receivedError = true
      const code: VoiceAppleErrorCode = isAppleErrorCode(msg.code) ? msg.code : 'helper-error'
      const message = typeof msg.message === 'string' ? msg.message : 'Apple voice helper error'
      this.lastError = message
      this.onEvent({ kind: 'apple-error', sessionToken: token, code, message })
    } else if (msg.kind === 'stopped') {
      active.receivedStopped = true
      this.onEvent({ kind: 'apple-stopped', sessionToken: token })
    }
  }

  private handleHelperDisconnected(active: ActiveAppleSession): void {
    const wasCurrent = this.session === active
    if (wasCurrent) {
      this.session = null
    }
    this.cleanupServer(active)
    if (wasCurrent) {
      this.onStatusChange()
      if (!active.stopping && !active.receivedError && !active.receivedStopped) {
        const message = 'Apple voice helper disconnected unexpectedly.'
        this.lastError = message
        this.onEvent({
          kind: 'apple-error',
          sessionToken: active.token,
          code: 'helper-error',
          message
        })
      }
    }
  }

  private cleanupServer(active: ActiveAppleSession): void {
    if (active.connectTimer) {
      clearTimeout(active.connectTimer)
      active.connectTimer = null
    }
    try {
      active.socket?.destroy()
    } catch {
      // Already closed.
    }
    active.socket = null
    try {
      active.server.close()
    } catch {
      // Already closed.
    }
    void unlink(active.socketPath).catch(() => {})
  }

  async stop(sessionToken?: string): Promise<void> {
    const active = this.session
    if (!active) return
    if (sessionToken && active.token !== sessionToken) return
    active.stopping = true
    this.session = null

    if (active.socket && !active.socket.destroyed) {
      this.sendCommand(active.socket, { cmd: 'stop' })
      active.socket.end()
    }

    const pid = active.helperPid
    this.cleanupServer(active)
    this.onStatusChange()

    if (pid && pid > 1) {
      const timer = setTimeout(() => {
        try {
          process.kill(pid, 'SIGTERM')
        } catch {
          // Process already exited.
        }
      }, 600)
      timer.unref()
    }
  }

  commitNow(sessionToken: string): void {
    if (!this.session || this.session.token !== sessionToken || !this.session.socket) return
    this.sendCommand(this.session.socket, { cmd: 'commit' })
  }

  discard(sessionToken: string): void {
    if (!this.session || this.session.token !== sessionToken || !this.session.socket) return
    this.sendCommand(this.session.socket, { cmd: 'discard' })
  }

  setPaused(sessionToken: string, paused: boolean): void {
    if (!this.session || this.session.token !== sessionToken || !this.session.socket) return
    this.sendCommand(this.session.socket, { cmd: 'pause', paused })
  }

  private sendCommand(socket: Socket, cmd: Record<string, unknown>): void {
    try {
      socket.write(`${JSON.stringify(cmd)}\n`)
    } catch {
      // Socket already closed.
    }
  }

  private sourceHash(): string {
    return createHash('sha256')
      .update(APPLE_VOICE_SWIFT_SOURCE)
      .update('\n---plist---\n')
      .update(APPLE_VOICE_INFO_PLIST)
      .digest('hex')
  }
}
