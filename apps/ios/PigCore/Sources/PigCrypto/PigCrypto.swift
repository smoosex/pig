import CryptoKit
import Foundation

public enum PigCryptoError: Error, Sendable, Equatable {
    case invalidBase64Url
    case invalidKeyLength
    case invalidNonceLength
    case invalidSequence
    case truncatedCiphertext
    case decryptionFailed
}

public enum FrameDirection: String, Sendable {
    case c2s
    case s2c

    var tagBytes: [UInt8] {
        switch self {
        case .c2s: return [0x43, 0x32, 0x53, 0x00] // "C2S\0"
        case .s2c: return [0x53, 0x32, 0x43, 0x00] // "S2C\0"
        }
    }
}

public struct RawX25519KeyPair: Sendable, Equatable {
    public let publicKey: String
    public let privateKey: String

    public init(publicKey: String, privateKey: String) {
        self.publicKey = publicKey
        self.privateKey = privateKey
    }
}

public struct DerivedSessionKeys: Sendable {
    public let c2sKey: SymmetricKey
    public let s2cKey: SymmetricKey
    public let mediaKey: SymmetricKey

    public init(c2sKey: SymmetricKey, s2cKey: SymmetricKey, mediaKey: SymmetricKey) {
        self.c2sKey = c2sKey
        self.s2cKey = s2cKey
        self.mediaKey = mediaKey
    }
}

public enum PigCrypto {
    public static func toBase64Url(_ data: Data) -> String {
        data.base64EncodedString()
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }

    public static func fromBase64Url(_ value: String) throws -> Data {
        var b64 = value
            .replacingOccurrences(of: "-", with: "+")
            .replacingOccurrences(of: "_", with: "/")
        let rem = b64.count % 4
        if rem > 0 {
            b64 += String(repeating: "=", count: 4 - rem)
        }
        guard let data = Data(base64Encoded: b64) else {
            throw PigCryptoError.invalidBase64Url
        }
        return data
    }

    public static func randomBytes(_ count: Int) -> Data {
        var bytes = [UInt8](repeating: 0, count: count)
        var rng = SystemRandomNumberGenerator()
        for i in 0..<count {
            bytes[i] = UInt8.random(in: 0...255, using: &rng)
        }
        return Data(bytes)
    }

    public static func randomTokenBase64Url(_ byteCount: Int = 16) -> String {
        toBase64Url(randomBytes(byteCount))
    }

    public static func generateX25519KeyPair() -> RawX25519KeyPair {
        let priv = Curve25519.KeyAgreement.PrivateKey()
        return RawX25519KeyPair(
            publicKey: toBase64Url(priv.publicKey.rawRepresentation),
            privateKey: toBase64Url(priv.rawRepresentation)
        )
    }

    public static func publicKeyFromPrivate(_ privateKeyBase64Url: String) throws -> String {
        let raw = try fromBase64Url(privateKeyBase64Url)
        guard raw.count == 32 else { throw PigCryptoError.invalidKeyLength }
        let priv = try Curve25519.KeyAgreement.PrivateKey(rawRepresentation: raw)
        return toBase64Url(priv.publicKey.rawRepresentation)
    }

    public static func x25519SharedSecret(
        privateKeyBase64Url: String,
        peerPublicKeyBase64Url: String
    ) throws -> Data {
        let privRaw = try fromBase64Url(privateKeyBase64Url)
        let pubRaw = try fromBase64Url(peerPublicKeyBase64Url)
        guard privRaw.count == 32, pubRaw.count == 32 else {
            throw PigCryptoError.invalidKeyLength
        }
        let priv = try Curve25519.KeyAgreement.PrivateKey(rawRepresentation: privRaw)
        let pub = try Curve25519.KeyAgreement.PublicKey(rawRepresentation: pubRaw)
        let shared = try priv.sharedSecretFromKeyAgreement(with: pub)
        return shared.withUnsafeBytes { Data($0) }
    }

    public static func hmacSha256Base64Url(key: Data, message: String) -> String {
        let symKey = SymmetricKey(data: key)
        let mac = HMAC<SHA256>.authenticationCode(for: Data(message.utf8), using: symKey)
        return toBase64Url(Data(mac))
    }

    public static func hmacSha256Base64Url(key: SymmetricKey, message: String) -> String {
        let mac = HMAC<SHA256>.authenticationCode(for: Data(message.utf8), using: key)
        return toBase64Url(Data(mac))
    }

    public static func constantTimeEqualBase64Url(_ a: String, _ b: String) -> Bool {
        guard let da = try? fromBase64Url(a), let db = try? fromBase64Url(b), da.count == db.count else {
            return false
        }
        var diff: UInt8 = 0
        for i in 0..<da.count {
            diff |= da[i] ^ db[i]
        }
        return diff == 0
    }

    public static func computePairInitProof(
        pairSecret: String,
        hostId: String,
        pairId: String,
        clientPubKey: String,
        clientEphPubKey: String,
        clientNonce: String
    ) throws -> String {
        let secret = try fromBase64Url(pairSecret)
        let message = [
            "pig-remote-pair-v1",
            hostId,
            pairId,
            clientPubKey,
            clientEphPubKey,
            clientNonce
        ].joined(separator: "|")
        return hmacSha256Base64Url(key: secret, message: message)
    }

    public static func computeAuthInitProof(
        staticSharedSecret: Data,
        hostId: String,
        deviceId: String,
        clientEphPubKey: String,
        clientNonce: String
    ) -> String {
        let message = [
            "pig-remote-auth-v1",
            hostId,
            deviceId,
            clientEphPubKey,
            clientNonce
        ].joined(separator: "|")
        return hmacSha256Base64Url(key: staticSharedSecret, message: message)
    }

    public static func computeHostOkProof(
        s2cKey: SymmetricKey,
        hostId: String,
        deviceId: String,
        clientEphPubKey: String,
        hostEphPubKey: String,
        clientNonce: String,
        hostNonce: String
    ) -> String {
        let message = [
            "pig-remote-host-ok-v1",
            hostId,
            deviceId,
            clientEphPubKey,
            hostEphPubKey,
            clientNonce,
            hostNonce
        ].joined(separator: "|")
        return hmacSha256Base64Url(key: s2cKey, message: message)
    }

    public static func deriveSessionKeys(
        dhStatic: Data,
        dhEphemeral: Data,
        clientNonce: String,
        hostNonce: String,
        hostId: String,
        deviceId: String
    ) throws -> DerivedSessionKeys {
        let clientNonceBytes = try fromBase64Url(clientNonce)
        let hostNonceBytes = try fromBase64Url(hostNonce)
        guard clientNonceBytes.count == 16, hostNonceBytes.count == 16 else {
            throw PigCryptoError.invalidNonceLength
        }
        var ikmData = Data()
        ikmData.append(dhStatic)
        ikmData.append(dhEphemeral)
        let ikm = SymmetricKey(data: ikmData)

        var salt = Data()
        salt.append(clientNonceBytes)
        salt.append(hostNonceBytes)

        let suffix = "\(hostId)|\(deviceId)"
        let c2sKey = HKDF<SHA256>.deriveKey(
            inputKeyMaterial: ikm,
            salt: salt,
            info: Data("pig-remote-v1-c2s|\(suffix)".utf8),
            outputByteCount: 32
        )
        let s2cKey = HKDF<SHA256>.deriveKey(
            inputKeyMaterial: ikm,
            salt: salt,
            info: Data("pig-remote-v1-s2c|\(suffix)".utf8),
            outputByteCount: 32
        )
        let mediaKey = HKDF<SHA256>.deriveKey(
            inputKeyMaterial: ikm,
            salt: salt,
            info: Data("pig-remote-v1-media|\(suffix)".utf8),
            outputByteCount: 32
        )
        return DerivedSessionKeys(c2sKey: c2sKey, s2cKey: s2cKey, mediaKey: mediaKey)
    }

    private static func buildFrameNonce(direction: FrameDirection, seq: Int) throws -> AES.GCM.Nonce {
        guard seq >= 1 else { throw PigCryptoError.invalidSequence }
        var bytes = Data(direction.tagBytes)
        var be = UInt64(seq).bigEndian
        withUnsafeBytes(of: &be) { bytes.append(contentsOf: $0) }
        return try AES.GCM.Nonce(data: bytes)
    }

    private static func buildFrameAad(direction: FrameDirection, seq: Int) -> Data {
        Data("pig-remote-v1|\(direction.rawValue)|\(seq)".utf8)
    }

    public static func encryptFrame(
        key: SymmetricKey,
        direction: FrameDirection,
        seq: Int,
        plaintext: Data
    ) throws -> String {
        let nonce = try buildFrameNonce(direction: direction, seq: seq)
        let aad = buildFrameAad(direction: direction, seq: seq)
        let sealed = try AES.GCM.seal(plaintext, using: key, nonce: nonce, authenticating: aad)
        var combined = Data()
        combined.append(sealed.ciphertext)
        combined.append(sealed.tag)
        return combined.base64EncodedString()
    }

    public static func decryptFrame(
        key: SymmetricKey,
        direction: FrameDirection,
        seq: Int,
        ctBase64: String
    ) throws -> Data {
        guard let combined = Data(base64Encoded: ctBase64), combined.count >= 16 else {
            throw PigCryptoError.truncatedCiphertext
        }
        let splitIndex = combined.count - 16
        let ciphertext = combined.subdata(in: 0..<splitIndex)
        let tag = combined.subdata(in: splitIndex..<combined.count)
        let nonce = try buildFrameNonce(direction: direction, seq: seq)
        let aad = buildFrameAad(direction: direction, seq: seq)
        let box = try AES.GCM.SealedBox(nonce: nonce, ciphertext: ciphertext, tag: tag)
        do {
            return try AES.GCM.open(box, using: key, authenticating: aad)
        } catch {
            throw PigCryptoError.decryptionFailed
        }
    }

    /// Decrypts binary media payload formatted as `12B nonce || ciphertext || 16B tag`.
    public static func decryptMediaBytes(
        mediaKey: SymmetricKey,
        mediaId: String,
        sealed: Data
    ) throws -> Data {
        guard sealed.count >= 28 else { throw PigCryptoError.truncatedCiphertext }
        let nonceData = sealed.subdata(in: 0..<12)
        let ciphertext = sealed.subdata(in: 12..<(sealed.count - 16))
        let tag = sealed.subdata(in: (sealed.count - 16)..<sealed.count)
        let nonce = try AES.GCM.Nonce(data: nonceData)
        let aad = Data("pig-remote-media-v1|\(mediaId)".utf8)
        let box = try AES.GCM.SealedBox(nonce: nonce, ciphertext: ciphertext, tag: tag)
        do {
            return try AES.GCM.open(box, using: mediaKey, authenticating: aad)
        } catch {
            throw PigCryptoError.decryptionFailed
        }
    }
}

/// Thread-safe bidirectional session cipher enforcing strictly increasing receive sequence numbers.
public actor RemoteSessionCipher {
    private let sendKey: SymmetricKey
    private let sendDir: FrameDirection
    private let recvKey: SymmetricKey
    private let recvDir: FrameDirection
    public nonisolated let mediaKey: SymmetricKey
    private var sendSeq = 0
    private var lastRecvSeq = 0

    public init(keys: DerivedSessionKeys, isClient: Bool = true) {
        if isClient {
            self.sendKey = keys.c2sKey
            self.sendDir = .c2s
            self.recvKey = keys.s2cKey
            self.recvDir = .s2c
        } else {
            self.sendKey = keys.s2cKey
            self.sendDir = .s2c
            self.recvKey = keys.c2sKey
            self.recvDir = .c2s
        }
        self.mediaKey = keys.mediaKey
    }

    public func seal(_ plaintext: Data) throws -> (seq: Int, ct: String) {
        sendSeq += 1
        let ct = try PigCrypto.encryptFrame(key: sendKey, direction: sendDir, seq: sendSeq, plaintext: plaintext)
        return (sendSeq, ct)
    }

    public func open(seq: Int, ct: String) throws -> Data {
        guard seq > lastRecvSeq else { throw PigCryptoError.invalidSequence }
        let plain = try PigCrypto.decryptFrame(key: recvKey, direction: recvDir, seq: seq, ctBase64: ct)
        lastRecvSeq = seq
        return plain
    }
}
