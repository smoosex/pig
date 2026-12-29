import { describe, expect, test } from 'bun:test'
import {
  decodePairingUri,
  encodePairingUri,
  REMOTE_PROTOCOL_VERSION,
  type RemotePairingPayload
} from '../src/shared/remote-protocol'
import {
  computeAuthInitProof,
  computeHostOkProof,
  computePairInitProof,
  decryptFrame,
  decryptMediaBytes,
  deriveSessionKeys,
  encryptFrame,
  encryptMediaBytes,
  generateX25519KeyPair,
  RemoteSessionCipher,
  safeEqualBase64Url,
  toBase64Url,
  x25519SharedSecret
} from '../src/main/remote/crypto'

describe('remote pairing URI & E2EE crypto', () => {
  test('encodes and decodes pairing URI roundtrip and rejects malformed payloads', () => {
    const payload: RemotePairingPayload = {
      v: REMOTE_PROTOCOL_VERSION,
      hostId: 'host-123',
      hostName: 'Smoose MacBook Pro',
      hostPubKey: toBase64Url(Buffer.alloc(32, 7)),
      endpoints: ['ws://192.168.1.10:19421', 'ws://100.64.0.9:19421'],
      relay: 'wss://relay.example.com',
      pairId: 'pair-abc',
      pairSecret: toBase64Url(Buffer.alloc(32, 9)),
      expiresAt: 1_800_000_000_000
    }
    const uri = encodePairingUri(payload)
    expect(uri.startsWith('pig://pair?d=')).toBe(true)
    expect(decodePairingUri(uri)).toEqual(payload)

    expect(decodePairingUri('https://example.com/?d=abc')).toBeNull()
    expect(decodePairingUri('pig://other?d=abc')).toBeNull()
    expect(decodePairingUri('pig://pair?d=not-valid-json')).toBeNull()
  })

  test('completes full X25519 static + ephemeral handshake and bidirectional encrypted framing', () => {
    const hostStatic = generateX25519KeyPair()
    const hostEph = generateX25519KeyPair()
    const clientStatic = generateX25519KeyPair()
    const clientEph = generateX25519KeyPair()

    const hostId = 'host-uuid-1'
    const deviceId = 'dev-uuid-1'
    const pairId = 'pair-1'
    const pairSecret = toBase64Url(Buffer.alloc(32, 0x42))
    const clientNonce = toBase64Url(Buffer.alloc(16, 0x11))
    const hostNonce = toBase64Url(Buffer.alloc(16, 0x22))

    // Pairing proof verified by host
    const pairProofClient = computePairInitProof({
      pairSecret,
      hostId,
      pairId,
      clientPubKey: clientStatic.publicKey,
      clientEphPubKey: clientEph.publicKey,
      clientNonce
    })
    const pairProofHost = computePairInitProof({
      pairSecret,
      hostId,
      pairId,
      clientPubKey: clientStatic.publicKey,
      clientEphPubKey: clientEph.publicKey,
      clientNonce
    })
    expect(safeEqualBase64Url(pairProofClient, pairProofHost)).toBe(true)

    // Returning auth proof
    const dhStaticClient = x25519SharedSecret(clientStatic.privateKey, hostStatic.publicKey)
    const dhStaticHost = x25519SharedSecret(hostStatic.privateKey, clientStatic.publicKey)
    expect(dhStaticClient.equals(dhStaticHost)).toBe(true)

    const authProof = computeAuthInitProof({
      staticSharedSecret: dhStaticClient,
      hostId,
      deviceId,
      clientEphPubKey: clientEph.publicKey,
      clientNonce
    })
    const authProofExpected = computeAuthInitProof({
      staticSharedSecret: dhStaticHost,
      hostId,
      deviceId,
      clientEphPubKey: clientEph.publicKey,
      clientNonce
    })
    expect(safeEqualBase64Url(authProof, authProofExpected)).toBe(true)

    // Session keys derived independently on both ends
    const dhEphClient = x25519SharedSecret(clientEph.privateKey, hostEph.publicKey)
    const dhEphHost = x25519SharedSecret(hostEph.privateKey, clientEph.publicKey)
    expect(dhEphClient.equals(dhEphHost)).toBe(true)

    const hostKeys = deriveSessionKeys({
      dhStatic: dhStaticHost,
      dhEphemeral: dhEphHost,
      clientNonce,
      hostNonce,
      hostId,
      deviceId
    })
    const clientKeys = deriveSessionKeys({
      dhStatic: dhStaticClient,
      dhEphemeral: dhEphClient,
      clientNonce,
      hostNonce,
      hostId,
      deviceId
    })
    expect(hostKeys.c2sKey.equals(clientKeys.c2sKey)).toBe(true)
    expect(hostKeys.s2cKey.equals(clientKeys.s2cKey)).toBe(true)
    expect(hostKeys.mediaKey.equals(clientKeys.mediaKey)).toBe(true)

    const hostProof = computeHostOkProof({
      s2cKey: hostKeys.s2cKey,
      hostId,
      deviceId,
      clientEphPubKey: clientEph.publicKey,
      hostEphPubKey: hostEph.publicKey,
      clientNonce,
      hostNonce
    })
    const hostProofExpected = computeHostOkProof({
      s2cKey: clientKeys.s2cKey,
      hostId,
      deviceId,
      clientEphPubKey: clientEph.publicKey,
      hostEphPubKey: hostEph.publicKey,
      clientNonce,
      hostNonce
    })
    expect(safeEqualBase64Url(hostProof, hostProofExpected)).toBe(true)

    // Bidirectional cipher + replay/tamper rejection
    const hostCipher = new RemoteSessionCipher(hostKeys.s2cKey, 's2c', hostKeys.c2sKey, 'c2s', hostKeys.mediaKey)
    const clientCipher = new RemoteSessionCipher(clientKeys.c2sKey, 'c2s', clientKeys.s2cKey, 's2c', clientKeys.mediaKey)

    const req = clientCipher.seal({ kind: 'req', id: '1', method: 'bot.getSnapshot' })
    expect(hostCipher.open(req.seq, req.ct)).toEqual({ kind: 'req', id: '1', method: 'bot.getSnapshot' })
    expect(() => hostCipher.open(req.seq, req.ct)).toThrow(/Replay/)

    const res = hostCipher.seal({ kind: 'res', id: '1', ok: true, data: { hello: 'pig' } })
    expect(clientCipher.open(res.seq, res.ct)).toEqual({ kind: 'res', id: '1', ok: true, data: { hello: 'pig' } })

    // Wrong direction AAD/nonce fails authentication
    expect(() => decryptFrame(hostKeys.s2cKey, 'c2s', res.seq, res.ct)).toThrow()

    // Media encryption roundtrip + wrong mediaId AAD rejection
    const rawBytes = Buffer.from('fake-png-bytes-1234567890')
    const sealedMedia = encryptMediaBytes(hostKeys.mediaKey, 'media-1', rawBytes)
    expect(decryptMediaBytes(clientKeys.mediaKey, 'media-1', sealedMedia).equals(rawBytes)).toBe(true)
    expect(() => decryptMediaBytes(clientKeys.mediaKey, 'media-2', sealedMedia)).toThrow()
  })

  test('produces deterministic cross-platform golden vector for Swift CryptoKit interop', () => {
    // Fixed deterministic inputs shared verbatim with apps/ios/PigCore/Tests/PigCoreTests/PigCryptoTests.swift
    const hostStaticPriv = toBase64Url(Buffer.from('0102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f20', 'hex'))
    const hostEphPriv = toBase64Url(Buffer.from('2122232425262728292a2b2c2d2e2f303132333435363738393a3b3c3d3e3f40', 'hex'))
    const clientStaticPriv = toBase64Url(Buffer.from('4142434445464748494a4b4c4d4e4f505152535455565758595a5b5c5d5e5f60', 'hex'))
    const clientEphPriv = toBase64Url(Buffer.from('6162636465666768696a6b6c6d6e6f707172737475767778797a7b7c7d7e7f80', 'hex'))

    // Derive public keys directly via node:crypto X25519 basepoint or from fixed known raw pubkeys
    const dhStatic = x25519SharedSecret(
      hostStaticPriv,
      // Curve25519 basepoint scalar mult for clientStaticPriv; computed below using keypair check
      (() => {
        // Compute pub from priv using Node createPublicKey(createPrivateKey(...))
        const { createPrivateKey, createPublicKey } = require('node:crypto') as typeof import('node:crypto')
        const pkcs8 = Buffer.concat([Buffer.from('302e020100300506032b656e04220420', 'hex'), Buffer.from(clientStaticPriv, 'base64url')])
        const spki = createPublicKey(createPrivateKey({ key: pkcs8, format: 'der', type: 'pkcs8' })).export({ format: 'der', type: 'spki' })
        return toBase64Url(spki.subarray(spki.length - 32))
      })()
    )
    const dhEph = x25519SharedSecret(
      hostEphPriv,
      (() => {
        const { createPrivateKey, createPublicKey } = require('node:crypto') as typeof import('node:crypto')
        const pkcs8 = Buffer.concat([Buffer.from('302e020100300506032b656e04220420', 'hex'), Buffer.from(clientEphPriv, 'base64url')])
        const spki = createPublicKey(createPrivateKey({ key: pkcs8, format: 'der', type: 'pkcs8' })).export({ format: 'der', type: 'spki' })
        return toBase64Url(spki.subarray(spki.length - 32))
      })()
    )

    const clientNonce = toBase64Url(Buffer.from('a0a1a2a3a4a5a6a7a8a9aaabacadaeaf', 'hex'))
    const hostNonce = toBase64Url(Buffer.from('b0b1b2b3b4b5b6b7b8b9babbbcbdbebf', 'hex'))
    const keys = deriveSessionKeys({
      dhStatic,
      dhEphemeral: dhEph,
      clientNonce,
      hostNonce,
      hostId: 'golden-host',
      deviceId: 'golden-device'
    })

    const ct = encryptFrame(keys.c2sKey, 'c2s', 1, '{"kind":"ping","ts":1700000000}')
    expect(keys.c2sKey.toString('hex')).toBe('14b3b6ac0fbb08f7045f776cdfb7981369c8b68a83abdc0212f572b60ed7a105')
    expect(keys.s2cKey.toString('hex')).toBe('4c5eda1d886f9e0ae7f87a4efe1e238330a0b199730b0df0175761935a8c8b20')
    expect(keys.mediaKey.toString('hex')).toBe('71d00e587c337331131c49ad235afb615d54a9725b510e358e0fb466c9ae9d2f')
    expect(ct).toBe('zsqCgSrM5cnyr2PsnILyazTd8JOTNh0d83v/EIlnkn3wsnlFfd4ut76Cy4jaBHY=')
    expect(decryptFrame(keys.c2sKey, 'c2s', 1, ct)).toBe('{"kind":"ping","ts":1700000000}')

    const fixedMediaNonce = Buffer.from('00112233445566778899aabb', 'hex')
    const mediaSealed = encryptMediaBytes(keys.mediaKey, 'img-1', Buffer.from('pig-media-golden', 'utf8'), fixedMediaNonce)
    expect(mediaSealed.toString('base64')).toBe('ABEiM0RVZneImaq77Ydsv5pV/3MRJPTSSrB6r2/AR1cIoEiHHh4iKOs/9nk=')
    expect(decryptMediaBytes(keys.mediaKey, 'img-1', mediaSealed).toString('utf8')).toBe('pig-media-golden')
  })
})
