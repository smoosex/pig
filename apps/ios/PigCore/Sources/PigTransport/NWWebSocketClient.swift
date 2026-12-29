import Foundation
import Network

public enum NWWebSocketError: LocalizedError, Sendable {
    case invalidURL
    case connectTimeout
    case closed(code: UInt16?, reason: String?)
    case protocolFailure(String)

    public var errorDescription: String? {
        switch self {
        case .invalidURL: return "Invalid WebSocket URL."
        case .connectTimeout: return "Connection timed out."
        case let .closed(_, reason): return reason ?? "Connection closed."
        case let .protocolFailure(msg): return msg
        }
    }
}

/// Native `Network.framework` WebSocket client (`ws://` and `wss://`) that connects directly to
/// RFC 1918 LAN and Tailscale `100.64.0.0/10` endpoints without triggering CFNetwork ATS blocks,
/// while Pig's application layer enforces X25519 + AES-256-GCM end-to-end encryption.
final class NWWebSocketConnection: @unchecked Sendable {
    private let connection: NWConnection
    private let queue = DispatchQueue(label: "dev.pig.ios.nwwebsocket")
    private var isClosed = false
    private let lock = NSLock()
    private var lastCloseCode: UInt16?

    var closeCode: UInt16? {
        lock.withLock { lastCloseCode }
    }

    private func recordCloseCode(_ code: UInt16) {
        lock.withLock { lastCloseCode = code }
    }

    init(url: URL) throws {
        guard let scheme = url.scheme?.lowercased(), scheme == "ws" || scheme == "wss", url.host != nil else {
            throw NWWebSocketError.invalidURL
        }
        let tlsOptions: NWProtocolTLS.Options? = (scheme == "wss") ? NWProtocolTLS.Options() : nil
        let tcpOptions = NWProtocolTCP.Options()
        tcpOptions.enableKeepalive = true
        tcpOptions.keepaliveIdle = 20

        let parameters = NWParameters(tls: tlsOptions, tcp: tcpOptions)
        let wsOptions = NWProtocolWebSocket.Options(.version13)
        wsOptions.autoReplyPing = true
        wsOptions.maximumMessageSize = 12 * 1024 * 1024
        parameters.defaultProtocolStack.applicationProtocols.insert(wsOptions, at: 0)

        self.connection = NWConnection(to: .url(url), using: parameters)
    }

    func connect(timeoutSeconds: Double = 3.5) async throws {
        try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
            let stateBox = ConnectContinuationBox(continuation: continuation)

            let timer = DispatchSource.makeTimerSource(queue: queue)
            timer.schedule(deadline: .now() + timeoutSeconds)
            timer.setEventHandler { [weak self] in
                if stateBox.resumeOnce(throwing: NWWebSocketError.connectTimeout) {
                    self?.cancel()
                }
            }
            timer.resume()

            connection.stateUpdateHandler = { [weak self] state in
                switch state {
                case .ready:
                    timer.cancel()
                    _ = stateBox.resumeOnce(returning: ())
                case let .waiting(err):
                    // Immediately fail fast on host-unreachable/refused errors instead of stalling for timeout.
                    if Self.isImmediateFailure(err) {
                        timer.cancel()
                        if stateBox.resumeOnce(throwing: err) {
                            self?.cancel()
                        }
                    }
                case let .failed(err):
                    timer.cancel()
                    if stateBox.resumeOnce(throwing: err) {
                        self?.cancel()
                    }
                case .cancelled:
                    timer.cancel()
                    _ = stateBox.resumeOnce(throwing: NWWebSocketError.closed(code: self?.closeCode, reason: "Cancelled"))
                default:
                    break
                }
            }

            connection.start(queue: queue)
        }
    }

    func sendText(_ text: String) async throws {
        let data = Data(text.utf8)
        let metadata = NWProtocolWebSocket.Metadata(opcode: .text)
        let context = NWConnection.ContentContext(identifier: "text", metadata: [metadata])

        try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
            connection.send(content: data, contentContext: context, isComplete: true, completion: .contentProcessed { error in
                if let error {
                    continuation.resume(throwing: error)
                } else {
                    continuation.resume(returning: ())
                }
            })
        }
    }

    func receiveText() async throws -> Data {
        while true {
            let (data, opcode, closeCode) = try await receiveNextMessage()
            if let closeCode {
                recordCloseCode(closeCode)
                throw NWWebSocketError.closed(code: closeCode, reason: nil)
            }
            switch opcode {
            case .text, .binary:
                return data
            case .close:
                throw NWWebSocketError.closed(code: self.closeCode, reason: nil)
            default:
                continue
            }
        }
    }

    func cancel() {
        lock.lock()
        let alreadyClosed = isClosed
        isClosed = true
        lock.unlock()
        if !alreadyClosed {
            connection.stateUpdateHandler = nil
            connection.cancel()
        }
    }

    private func receiveNextMessage() async throws -> (Data, NWProtocolWebSocket.Opcode, UInt16?) {
        try await withCheckedThrowingContinuation { continuation in
            connection.receiveMessage { [weak self] data, context, _, error in
                if let error {
                    continuation.resume(throwing: error)
                    return
                }
                if let meta = context?.protocolMetadata(definition: NWProtocolWebSocket.definition) as? NWProtocolWebSocket.Metadata {
                    if meta.opcode == .close {
                        let rawCode = Self.extractCloseCode(meta.closeCode)
                        self?.lock.lock()
                        self?.lastCloseCode = rawCode
                        self?.lock.unlock()
                        continuation.resume(returning: (Data(), .close, rawCode))
                        return
                    }
                    continuation.resume(returning: (data ?? Data(), meta.opcode, nil))
                    return
                }
                guard let data, !data.isEmpty else {
                    continuation.resume(throwing: NWWebSocketError.closed(code: self?.closeCode, reason: nil))
                    return
                }
                continuation.resume(returning: (data, .text, nil))
            }
        }
    }

    private static func extractCloseCode(_ closeCode: NWProtocolWebSocket.CloseCode) -> UInt16 {
        switch closeCode {
        case let .protocolCode(code):
            return code.rawValue
        case let .applicationCode(code):
            return code
        case let .privateCode(code):
            return code
        @unknown default:
            return 1000
        }
    }

    private static func isImmediateFailure(_ error: NWError) -> Bool {
        if case let .posix(code) = error {
            return code == .ECONNREFUSED || code == .EHOSTUNREACH || code == .ENETUNREACH || code == .EHOSTDOWN
        }
        return false
    }
}

private final class ConnectContinuationBox: @unchecked Sendable {
    private let lock = NSLock()
    private var continuation: CheckedContinuation<Void, Error>?

    init(continuation: CheckedContinuation<Void, Error>) {
        self.continuation = continuation
    }

    func resumeOnce(returning value: Void) -> Bool {
        lock.lock()
        let cont = continuation
        continuation = nil
        lock.unlock()
        cont?.resume(returning: value)
        return cont != nil
    }

    func resumeOnce(throwing error: Error) -> Bool {
        lock.lock()
        let cont = continuation
        continuation = nil
        lock.unlock()
        cont?.resume(throwing: error)
        return cont != nil
    }
}
