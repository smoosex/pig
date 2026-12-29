import CryptoKit
import Foundation
import PigCrypto
import PigProtocol

public enum RemoteClientError: LocalizedError, Sendable {
    case invalidEndpoint
    case notConnected
    case authRejected(code: String, message: String)
    case hostProofMismatch
    case rpcFailed(code: String, message: String)
    case rpcTimeout
    case invalidResponse
    case mediaFetchFailed(Int)

    public var errorDescription: String? {
        switch self {
        case .invalidEndpoint: return "Invalid host endpoint URL."
        case .notConnected: return "Not connected to Pig Desktop."
        case let .authRejected(_, message): return message
        case .hostProofMismatch: return "Desktop host identity proof failed verification."
        case let .rpcFailed(_, message): return message
        case .rpcTimeout: return "Request timed out."
        case .invalidResponse: return "Received an invalid response from desktop."
        case let .mediaFetchFailed(status): return "Failed to load media (HTTP \(status))."
        }
    }
}

public enum RemoteConnectionEvent: Sendable {
    case connected(hostName: String, endpoint: String)
    case serverEvent(RemoteServerEvent)
    case disconnected(error: String?, revoked: Bool)
}

private struct EncodableRequestEnvelope<Params: Encodable>: Encodable {
    let kind = "req"
    let id: String
    let method: String
    let params: Params?
}

private struct EmptyParams: Encodable {}

private struct GetMediaRpcParams: Encodable {
    let mediaId: String
}

private struct GetMediaRpcResponse: Decodable, Sendable {
    let mimeType: String
    let data: String
}

private struct WireHeader: Decodable {
    let type: String
}

private struct RawServerEnvelopeHeader: Decodable {
    let kind: String
    let id: String?
    let ok: Bool?
    let error: RemoteRpcErrorPayload?
    let seq: Int?
}

private struct RawEventEnvelope: Decodable {
    let kind: String
    let seq: Int
    let event: RemoteServerEvent
}

private struct RawResEnvelope<DataType: Decodable>: Decodable {
    let kind: String
    let id: String
    let ok: Bool
    let data: DataType?
    let error: RemoteRpcErrorPayload?
}

/// Authenticated, end-to-end encrypted WebSocket client for Pig Desktop over `Network.framework`.
/// Works seamlessly across RFC 1918 LAN, Tailscale `100.64.0.0/10`, and `wss://` Relay endpoints.
public actor RemoteClient {
    private var connection: NWWebSocketConnection?
    private var cipher: RemoteSessionCipher?
    private var activeEndpointURL: URL?
    private var sessionToken: String?
    private var receiveTask: Task<Void, Never>?
    private var pendingRequests: [String: CheckedContinuation<Data, Error>] = [:]
    private var eventContinuation: AsyncStream<RemoteConnectionEvent>.Continuation?

    public init() {}

    public func makeEventStream() -> AsyncStream<RemoteConnectionEvent> {
        AsyncStream { continuation in
            self.eventContinuation = continuation
        }
    }

    /// Pairs a fresh device using a scanned QR payload, returning the persisted profile & private key.
    public func pair(
        payload: RemotePairingPayload,
        deviceName: String,
        replaceDeviceId: String? = nil
    ) async throws -> (profile: PairedHostProfile, clientPrivateKey: String) {
        let clientKeys = PigCrypto.generateX25519KeyPair()
        let clientEph = PigCrypto.generateX25519KeyPair()
        let clientNonce = PigCrypto.randomTokenBase64Url(16)
        let proof = try PigCrypto.computePairInitProof(
            pairSecret: payload.pairSecret,
            hostId: payload.hostId,
            pairId: payload.pairId,
            clientPubKey: clientKeys.publicKey,
            clientEphPubKey: clientEph.publicKey,
            clientNonce: clientNonce
        )
        let initFrame = RemotePairInitFrame(
            pairId: payload.pairId,
            deviceName: deviceName,
            platform: "ios",
            replaceDeviceId: replaceDeviceId,
            clientPubKey: clientKeys.publicKey,
            clientEphPubKey: clientEph.publicKey,
            clientNonce: clientNonce,
            proof: proof
        )

        let (authOk, endpoint) = try await connectAndHandshake(
            endpoints: payload.endpoints,
            hostId: payload.hostId,
            hostPubKey: payload.hostPubKey,
            clientPrivateKey: clientKeys.privateKey,
            clientEph: clientEph,
            clientNonce: clientNonce,
            handshakeFrame: initFrame
        )

        let profile = PairedHostProfile(
            hostId: authOk.hostId,
            hostName: authOk.hostName,
            hostPubKey: payload.hostPubKey,
            deviceId: authOk.deviceId,
            endpoints: payload.endpoints,
            relay: payload.relay,
            pairedAt: Date(),
            lastConnectedAt: Date()
        )
        eventContinuation?.yield(.connected(hostName: authOk.hostName, endpoint: endpoint.absoluteString))
        return (profile, clientKeys.privateKey)
    }

    /// Reconnects an already-paired device using its Keychain static private key.
    public func connect(
        profile: PairedHostProfile,
        clientPrivateKey: String
    ) async throws -> RemoteAuthOkFrame {
        let clientEph = PigCrypto.generateX25519KeyPair()
        let clientNonce = PigCrypto.randomTokenBase64Url(16)
        let dhStatic = try PigCrypto.x25519SharedSecret(
            privateKeyBase64Url: clientPrivateKey,
            peerPublicKeyBase64Url: profile.hostPubKey
        )
        let proof = PigCrypto.computeAuthInitProof(
            staticSharedSecret: dhStatic,
            hostId: profile.hostId,
            deviceId: profile.deviceId,
            clientEphPubKey: clientEph.publicKey,
            clientNonce: clientNonce
        )
        let initFrame = RemoteAuthInitFrame(
            deviceId: profile.deviceId,
            clientEphPubKey: clientEph.publicKey,
            clientNonce: clientNonce,
            proof: proof
        )

        let (authOk, endpoint) = try await connectAndHandshake(
            endpoints: profile.endpoints,
            hostId: profile.hostId,
            hostPubKey: profile.hostPubKey,
            clientPrivateKey: clientPrivateKey,
            clientEph: clientEph,
            clientNonce: clientNonce,
            handshakeFrame: initFrame
        )
        eventContinuation?.yield(.connected(hostName: authOk.hostName, endpoint: endpoint.absoluteString))
        return authOk
    }

    public func disconnect() {
        receiveTask?.cancel()
        receiveTask = nil
        connection?.cancel()
        connection = nil
        cipher = nil
        sessionToken = nil
        activeEndpointURL = nil
        failAllPending(RemoteClientError.notConnected)
    }

    public func call<Params: Encodable, Result: Decodable & Sendable>(
        method: String,
        params: Params,
        as _: Result.Type = Result.self
    ) async throws -> Result {
        guard let conn = connection, let cipher else {
            throw RemoteClientError.notConnected
        }
        let reqId = UUID().uuidString
        let envelope = EncodableRequestEnvelope(id: reqId, method: method, params: params)
        let plaintext = try JSONEncoder().encode(envelope)
        let (seq, ct) = try await cipher.seal(plaintext)
        let wireData = try JSONEncoder().encode(RemoteEncryptedFrame(seq: seq, ct: ct))
        guard let wireString = String(data: wireData, encoding: .utf8) else {
            throw RemoteClientError.invalidResponse
        }

        let rawResponse: Data = try await withCheckedThrowingContinuation { continuation in
            pendingRequests[reqId] = continuation
            Task {
                do {
                    try await conn.sendText(wireString)
                } catch {
                    self.failRequest(id: reqId, error: error)
                }
            }
            Task {
                try? await Task.sleep(for: .seconds(20))
                self.failRequest(id: reqId, error: RemoteClientError.rpcTimeout)
            }
        }

        let decoded = try JSONDecoder().decode(RawResEnvelope<Result>.self, from: rawResponse)
        if decoded.ok {
            guard let data = decoded.data else {
                throw RemoteClientError.invalidResponse
            }
            return data
        } else {
            let err = decoded.error ?? RemoteRpcErrorPayload(code: "RPC_ERROR", message: "Request failed")
            throw RemoteClientError.rpcFailed(code: err.code, message: err.message)
        }
    }

    public func call<Result: Decodable & Sendable>(
        method: String,
        as _: Result.Type = Result.self
    ) async throws -> Result {
        try await call(method: method, params: EmptyParams(), as: Result.self)
    }

    /// Fetches a Bot timeline media asset over the active E2EE WebSocket (works identically on LAN, Tailscale, and Relay).
    public func fetchMedia(mediaId: String) async throws -> Data {
        let res: GetMediaRpcResponse = try await call(
            method: "bot.getMedia",
            params: GetMediaRpcParams(mediaId: mediaId),
            as: GetMediaRpcResponse.self
        )
        guard let raw = Data(base64Encoded: res.data) else {
            throw RemoteClientError.invalidResponse
        }
        return raw
    }

    // MARK: - Internal Handshake & Receive Loop

    private func connectAndHandshake<InitFrame: Encodable>(
        endpoints: [String],
        hostId: String,
        hostPubKey: String,
        clientPrivateKey: String,
        clientEph: RawX25519KeyPair,
        clientNonce: String,
        handshakeFrame: InitFrame
    ) async throws -> (RemoteAuthOkFrame, URL) {
        disconnect()
        let urls = endpoints.compactMap { URL(string: $0) }
        guard !urls.isEmpty else { throw RemoteClientError.invalidEndpoint }

        let handshakeData = try JSONEncoder().encode(handshakeFrame)
        guard let handshakeText = String(data: handshakeData, encoding: .utf8) else {
            throw RemoteClientError.invalidResponse
        }

        var lastError: Error = RemoteClientError.invalidEndpoint
        for url in urls {
            let conn: NWWebSocketConnection
            do {
                conn = try NWWebSocketConnection(url: url)
            } catch {
                lastError = error
                continue
            }

            do {
                try await conn.connect(timeoutSeconds: 3.5)
                try await conn.sendText(handshakeText)
                let data = try await conn.receiveText()

                let header = try JSONDecoder().decode(WireHeader.self, from: data)
                if header.type == "auth_error" {
                    let errFrame = try JSONDecoder().decode(RemoteAuthErrorFrame.self, from: data)
                    conn.cancel()
                    throw RemoteClientError.authRejected(code: errFrame.code, message: errFrame.message)
                }
                guard header.type == "auth_ok" else {
                    conn.cancel()
                    throw RemoteClientError.invalidResponse
                }

                let authOk = try JSONDecoder().decode(RemoteAuthOkFrame.self, from: data)
                let dhStatic = try PigCrypto.x25519SharedSecret(
                    privateKeyBase64Url: clientPrivateKey,
                    peerPublicKeyBase64Url: hostPubKey
                )
                let dhEph = try PigCrypto.x25519SharedSecret(
                    privateKeyBase64Url: clientEph.privateKey,
                    peerPublicKeyBase64Url: authOk.hostEphPubKey
                )
                let sessionKeys = try PigCrypto.deriveSessionKeys(
                    dhStatic: dhStatic,
                    dhEphemeral: dhEph,
                    clientNonce: clientNonce,
                    hostNonce: authOk.hostNonce,
                    hostId: authOk.hostId,
                    deviceId: authOk.deviceId
                )
                let expectedProof = PigCrypto.computeHostOkProof(
                    s2cKey: sessionKeys.s2cKey,
                    hostId: authOk.hostId,
                    deviceId: authOk.deviceId,
                    clientEphPubKey: clientEph.publicKey,
                    hostEphPubKey: authOk.hostEphPubKey,
                    clientNonce: clientNonce,
                    hostNonce: authOk.hostNonce
                )
                guard PigCrypto.constantTimeEqualBase64Url(expectedProof, authOk.hostProof) else {
                    conn.cancel()
                    throw RemoteClientError.hostProofMismatch
                }

                let activeCipher = RemoteSessionCipher(keys: sessionKeys, isClient: true)
                self.connection = conn
                self.cipher = activeCipher
                self.activeEndpointURL = url
                self.sessionToken = authOk.sessionToken
                self.startReceiveLoop(conn: conn, cipher: activeCipher)
                return (authOk, url)
            } catch let authErr as RemoteClientError {
                conn.cancel()
                if case .authRejected = authErr {
                    throw authErr
                }
                lastError = authErr
            } catch {
                conn.cancel()
                lastError = error
            }
        }

        throw lastError
    }

    private func startReceiveLoop(conn: NWWebSocketConnection, cipher: RemoteSessionCipher) {
        receiveTask?.cancel()
        receiveTask = Task { [weak self] in
            while !Task.isCancelled {
                do {
                    let rawData = try await conn.receiveText()
                    await self?.handleIncomingFrame(rawData, cipher: cipher)
                } catch {
                    let revoked = conn.closeCode == 4003
                    await self?.handleDisconnect(
                        conn: conn,
                        error: revoked ? "This device was revoked on Pig Desktop." : error.localizedDescription,
                        revoked: revoked
                    )
                    return
                }
            }
        }
    }

    private func handleIncomingFrame(_ rawData: Data, cipher: RemoteSessionCipher) async {
        guard let enc = try? JSONDecoder().decode(RemoteEncryptedFrame.self, from: rawData), enc.type == "enc" else {
            return
        }
        guard let plaintext = try? await cipher.open(seq: enc.seq, ct: enc.ct) else {
            disconnect()
            eventContinuation?.yield(.disconnected(error: "Encrypted frame verification failed.", revoked: false))
            return
        }
        guard let header = try? JSONDecoder().decode(RawServerEnvelopeHeader.self, from: plaintext) else {
            return
        }
        switch header.kind {
        case "res":
            if let reqId = header.id, let cont = pendingRequests.removeValue(forKey: reqId) {
                cont.resume(returning: plaintext)
            }
        case "event":
            if let decoded = try? JSONDecoder().decode(RawEventEnvelope.self, from: plaintext) {
                eventContinuation?.yield(.serverEvent(decoded.event))
            }
        case "pong":
            break
        default:
            break
        }
    }

    private func handleDisconnect(conn: NWWebSocketConnection, error: String?, revoked: Bool) {
        guard connection === conn else { return }
        connection = nil
        cipher = nil
        sessionToken = nil
        activeEndpointURL = nil
        failAllPending(RemoteClientError.notConnected)
        eventContinuation?.yield(.disconnected(error: error, revoked: revoked))
    }

    private func failRequest(id: String, error: Error) {
        if let cont = pendingRequests.removeValue(forKey: id) {
            cont.resume(throwing: error)
        }
    }

    private func failAllPending(_ error: Error) {
        let pending = pendingRequests
        pendingRequests.removeAll()
        for (_, cont) in pending {
            cont.resume(throwing: error)
        }
    }
}
