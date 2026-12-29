import CryptoKit
import Foundation
import PigCrypto
import Testing

struct PigCryptoTests {
    /// Verifies exact byte-for-byte interoperability against Node `src/main/remote/crypto.ts` golden vectors.
    @Test func matchesNodeCryptoGoldenVectors() throws {
        let hostStaticPriv = PigCrypto.toBase64Url(hex("0102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f20"))
        let hostEphPriv    = PigCrypto.toBase64Url(hex("2122232425262728292a2b2c2d2e2f303132333435363738393a3b3c3d3e3f40"))
        let cliStaticPriv  = PigCrypto.toBase64Url(hex("4142434445464748494a4b4c4d4e4f505152535455565758595a5b5c5d5e5f60"))
        let cliEphPriv     = PigCrypto.toBase64Url(hex("6162636465666768696a6b6c6d6e6f707172737475767778797a7b7c7d7e7f80"))

        let hostStaticPub = try PigCrypto.publicKeyFromPrivate(hostStaticPriv)
        let hostEphPub    = try PigCrypto.publicKeyFromPrivate(hostEphPriv)
        let cliStaticPub  = try PigCrypto.publicKeyFromPrivate(cliStaticPriv)
        let cliEphPub     = try PigCrypto.publicKeyFromPrivate(cliEphPriv)

        #expect(hostStaticPub == "B6N8vBQgk8i3VdwbEOhstCY3StFqqFPtC9_AsrhtHHw")
        #expect(hostEphPub == "WGmv9FBUlzLLqu1eXfmzCm2jHLDldCutWtShp2jxpns")
        #expect(cliStaticPub == "ZLEBsdC-WocEvQePmJUAH8A-jp-VIvGI3RKNmEbUhGY")
        #expect(cliEphPub == "JE_juWPomd0pW6_84kjTUw86mnR5ugYwAmgOv-etrUk")

        let clientNonce = PigCrypto.toBase64Url(hex("a0a1a2a3a4a5a6a7a8a9aaabacadaeaf"))
        let hostNonce   = PigCrypto.toBase64Url(hex("b0b1b2b3b4b5b6b7b8b9babbbcbdbebf"))
        let pairSecret  = PigCrypto.toBase64Url(hex("101112131415161718191a1b1c1d1e1f202122232425262728292a2b2c2d2e2f"))

        let pairProof = try PigCrypto.computePairInitProof(
            pairSecret: pairSecret,
            hostId: "golden-host",
            pairId: "golden-pair",
            clientPubKey: cliStaticPub,
            clientEphPubKey: cliEphPub,
            clientNonce: clientNonce
        )
        #expect(pairProof == "OKqpVfthLgLi5ZMJVAc0wAL2YgEB7w3H8iWnvHiETEc")

        let dhStatic = try PigCrypto.x25519SharedSecret(privateKeyBase64Url: cliStaticPriv, peerPublicKeyBase64Url: hostStaticPub)
        let dhEph    = try PigCrypto.x25519SharedSecret(privateKeyBase64Url: cliEphPriv, peerPublicKeyBase64Url: hostEphPub)

        let authProof = PigCrypto.computeAuthInitProof(
            staticSharedSecret: dhStatic,
            hostId: "golden-host",
            deviceId: "golden-device",
            clientEphPubKey: cliEphPub,
            clientNonce: clientNonce
        )
        #expect(authProof == "4oenjKn-Doqs2Al_xb1jpLTC2-OpCYzYykbC-JMKfXE")

        let keys = try PigCrypto.deriveSessionKeys(
            dhStatic: dhStatic,
            dhEphemeral: dhEph,
            clientNonce: clientNonce,
            hostNonce: hostNonce,
            hostId: "golden-host",
            deviceId: "golden-device"
        )

        #expect(hexString(keys.c2sKey) == "14b3b6ac0fbb08f7045f776cdfb7981369c8b68a83abdc0212f572b60ed7a105")
        #expect(hexString(keys.s2cKey) == "4c5eda1d886f9e0ae7f87a4efe1e238330a0b199730b0df0175761935a8c8b20")
        #expect(hexString(keys.mediaKey) == "71d00e587c337331131c49ad235afb615d54a9725b510e358e0fb466c9ae9d2f")

        let hostProof = PigCrypto.computeHostOkProof(
            s2cKey: keys.s2cKey,
            hostId: "golden-host",
            deviceId: "golden-device",
            clientEphPubKey: cliEphPub,
            hostEphPubKey: hostEphPub,
            clientNonce: clientNonce,
            hostNonce: hostNonce
        )
        #expect(hostProof == "7mEPtRUwOvhr6AZbO2y_fqgLkwa3_cEpgNaJDNigvaQ")

        let frameCt = try PigCrypto.encryptFrame(
            key: keys.c2sKey,
            direction: .c2s,
            seq: 1,
            plaintext: Data(#"{"kind":"ping","ts":1700000000}"#.utf8)
        )
        #expect(frameCt == "zsqCgSrM5cnyr2PsnILyazTd8JOTNh0d83v/EIlnkn3wsnlFfd4ut76Cy4jaBHY=")

        let nodeMediaSealed = Data(base64Encoded: "ABEiM0RVZneImaq77Ydsv5pV/3MRJPTSSrB6r2/AR1cIoEiHHh4iKOs/9nk=")!
        let mediaPlain = try PigCrypto.decryptMediaBytes(mediaKey: keys.mediaKey, mediaId: "img-1", sealed: nodeMediaSealed)
        #expect(String(data: mediaPlain, encoding: .utf8) == "pig-media-golden")
    }

    @Test func sessionCipherRejectsReplayedSequence() async throws {
        let host = PigCrypto.generateX25519KeyPair()
        let client = PigCrypto.generateX25519KeyPair()
        let dh = try PigCrypto.x25519SharedSecret(privateKeyBase64Url: client.privateKey, peerPublicKeyBase64Url: host.publicKey)
        let keys = try PigCrypto.deriveSessionKeys(
            dhStatic: dh,
            dhEphemeral: dh,
            clientNonce: PigCrypto.randomTokenBase64Url(16),
            hostNonce: PigCrypto.randomTokenBase64Url(16),
            hostId: "h",
            deviceId: "d"
        )
        let clientCipher = RemoteSessionCipher(keys: keys, isClient: true)
        let hostCipher = RemoteSessionCipher(keys: keys, isClient: false)

        let sealed = try await clientCipher.seal(Data("hello".utf8))
        let opened = try await hostCipher.open(seq: sealed.seq, ct: sealed.ct)
        #expect(String(data: opened, encoding: .utf8) == "hello")

        await #expect(throws: PigCryptoError.invalidSequence) {
            _ = try await hostCipher.open(seq: sealed.seq, ct: sealed.ct)
        }
    }

    private func hex(_ string: String) -> Data {
        var bytes: [UInt8] = []
        var idx = string.startIndex
        while idx < string.endIndex {
            let next = string.index(idx, offsetBy: 2)
            bytes.append(UInt8(string[idx..<next], radix: 16)!)
            idx = next
        }
        return Data(bytes)
    }

    private func hexString(_ key: SymmetricKey) -> String {
        key.withUnsafeBytes { bytes in
            bytes.map { String(format: "%02x", $0) }.joined()
        }
    }
}
