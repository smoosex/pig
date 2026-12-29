/**
 * Application-layer end-to-end encryption for Pig Remote Gateway (`remote/v1`).
 *
 * Uses standard primitives natively supported by both Node `node:crypto` and Apple `CryptoKit`:
 * - X25519 static + ephemeral Diffie-Hellman (mutual authentication + forward secrecy)
 * - HKDF-SHA256 directional key derivation (`c2sKey`, `s2cKey`, `mediaKey`)
 * - HMAC-SHA256 handshake authentication proofs
 * - AES-256-GCM authenticated framing with monotonic sequence anti-replay
 */
import {
  createCipheriv,
  createDecipheriv,
  createHmac,
  createPrivateKey,
  createPublicKey,
  diffieHellman,
  generateKeyPairSync,
  hkdfSync,
  randomBytes,
  timingSafeEqual,
  type KeyObject
} from 'node:crypto'

// RFC 8410 ASN.1 DER prefixes for raw 32-byte X25519 keys.
const X25519_SPKI_PREFIX = Buffer.from('302a300506032b656e032100', 'hex')
const X25519_PKCS8_PREFIX = Buffer.from('302e020100300506032b656e04220420', 'hex')

const AES_GCM_TAG_BYTES = 16
const AES_GCM_NONCE_BYTES = 12
const DIRECTION_TAG_C2S = Buffer.from([0x43, 0x32, 0x53, 0x00]) // "C2S\0"
const DIRECTION_TAG_S2C = Buffer.from([0x53, 0x32, 0x43, 0x00]) // "S2C\0"

export type FrameDirection = 'c2s' | 's2c'

export interface RawX25519KeyPair {
  /** Base64url-encoded 32-byte raw public key. */
  publicKey: string
  /** Base64url-encoded 32-byte raw private key. */
  privateKey: string
}

export interface DerivedSessionKeys {
  c2sKey: Buffer
  s2cKey: Buffer
  mediaKey: Buffer
}

export function toBase64Url(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('base64url')
}

export function fromBase64Url(value: string): Buffer {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) {
    throw new Error('Invalid base64url encoding')
  }
  return Buffer.from(value, 'base64url')
}

export function randomTokenBase64Url(byteLength = 32): string {
  return randomBytes(byteLength).toString('base64url')
}

export function generateX25519KeyPair(): RawX25519KeyPair {
  const { publicKey, privateKey } = generateKeyPairSync('x25519')
  const spki = publicKey.export({ format: 'der', type: 'spki' })
  const pkcs8 = privateKey.export({ format: 'der', type: 'pkcs8' })
  const rawPub = spki.subarray(spki.length - 32)
  const rawPriv = pkcs8.subarray(pkcs8.length - 32)
  return {
    publicKey: toBase64Url(rawPub),
    privateKey: toBase64Url(rawPriv)
  }
}

function importX25519PublicKey(rawBase64Url: string): KeyObject {
  const raw = fromBase64Url(rawBase64Url)
  if (raw.length !== 32) throw new Error('X25519 public key must be 32 bytes')
  return createPublicKey({
    key: Buffer.concat([X25519_SPKI_PREFIX, raw]),
    format: 'der',
    type: 'spki'
  })
}

function importX25519PrivateKey(rawBase64Url: string): KeyObject {
  const raw = fromBase64Url(rawBase64Url)
  if (raw.length !== 32) throw new Error('X25519 private key must be 32 bytes')
  return createPrivateKey({
    key: Buffer.concat([X25519_PKCS8_PREFIX, raw]),
    format: 'der',
    type: 'pkcs8'
  })
}

export function x25519SharedSecret(privateKeyBase64Url: string, peerPublicKeyBase64Url: string): Buffer {
  const priv = importX25519PrivateKey(privateKeyBase64Url)
  const pub = importX25519PublicKey(peerPublicKeyBase64Url)
  return diffieHellman({ privateKey: priv, publicKey: pub })
}

export function hmacSha256Base64Url(key: Buffer, message: string): string {
  return createHmac('sha256', key).update(message, 'utf8').digest('base64url')
}

export function safeEqualBase64Url(a: string, b: string): boolean {
  try {
    const bufA = fromBase64Url(a)
    const bufB = fromBase64Url(b)
    return bufA.length === bufB.length && timingSafeEqual(bufA, bufB)
  } catch {
    return false
  }
}

export function computePairInitProof(params: {
  pairSecret: string
  hostId: string
  pairId: string
  clientPubKey: string
  clientEphPubKey: string
  clientNonce: string
}): string {
  const secret = fromBase64Url(params.pairSecret)
  const message = [
    'pig-remote-pair-v1',
    params.hostId,
    params.pairId,
    params.clientPubKey,
    params.clientEphPubKey,
    params.clientNonce
  ].join('|')
  return hmacSha256Base64Url(secret, message)
}

export function computeAuthInitProof(params: {
  staticSharedSecret: Buffer
  hostId: string
  deviceId: string
  clientEphPubKey: string
  clientNonce: string
}): string {
  const message = [
    'pig-remote-auth-v1',
    params.hostId,
    params.deviceId,
    params.clientEphPubKey,
    params.clientNonce
  ].join('|')
  return hmacSha256Base64Url(params.staticSharedSecret, message)
}

export function computeHostOkProof(params: {
  s2cKey: Buffer
  hostId: string
  deviceId: string
  clientEphPubKey: string
  hostEphPubKey: string
  clientNonce: string
  hostNonce: string
}): string {
  const message = [
    'pig-remote-host-ok-v1',
    params.hostId,
    params.deviceId,
    params.clientEphPubKey,
    params.hostEphPubKey,
    params.clientNonce,
    params.hostNonce
  ].join('|')
  return hmacSha256Base64Url(params.s2cKey, message)
}

export function deriveSessionKeys(params: {
  dhStatic: Buffer
  dhEphemeral: Buffer
  clientNonce: string
  hostNonce: string
  hostId: string
  deviceId: string
}): DerivedSessionKeys {
  const clientNonceBytes = fromBase64Url(params.clientNonce)
  const hostNonceBytes = fromBase64Url(params.hostNonce)
  if (clientNonceBytes.length !== 16 || hostNonceBytes.length !== 16) {
    throw new Error('Handshake nonces must be 16 bytes')
  }
  const ikm = Buffer.concat([params.dhStatic, params.dhEphemeral])
  const salt = Buffer.concat([clientNonceBytes, hostNonceBytes])
  const suffix = `${params.hostId}|${params.deviceId}`
  const c2sKey = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from(`pig-remote-v1-c2s|${suffix}`, 'utf8'), 32))
  const s2cKey = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from(`pig-remote-v1-s2c|${suffix}`, 'utf8'), 32))
  const mediaKey = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from(`pig-remote-v1-media|${suffix}`, 'utf8'), 32))
  return { c2sKey, s2cKey, mediaKey }
}

function buildFrameNonce(direction: FrameDirection, seq: number): Buffer {
  if (!Number.isSafeInteger(seq) || seq < 1) {
    throw new Error('Frame sequence must be a positive safe integer')
  }
  const nonce = Buffer.allocUnsafe(AES_GCM_NONCE_BYTES)
  ;(direction === 'c2s' ? DIRECTION_TAG_C2S : DIRECTION_TAG_S2C).copy(nonce, 0)
  nonce.writeBigUInt64BE(BigInt(seq), 4)
  return nonce
}

function buildFrameAad(direction: FrameDirection, seq: number): Buffer {
  return Buffer.from(`pig-remote-v1|${direction}|${seq}`, 'utf8')
}

export function encryptFrame(key: Buffer, direction: FrameDirection, seq: number, plaintext: string): string {
  const nonce = buildFrameNonce(direction, seq)
  const cipher = createCipheriv('aes-256-gcm', key, nonce)
  cipher.setAAD(buildFrameAad(direction, seq))
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()])
  const tag = cipher.getAuthTag()
  return Buffer.concat([encrypted, tag]).toString('base64')
}

export function decryptFrame(key: Buffer, direction: FrameDirection, seq: number, ctBase64: string): string {
  const combined = Buffer.from(ctBase64, 'base64')
  if (combined.length < AES_GCM_TAG_BYTES) {
    throw new Error('Encrypted frame is truncated')
  }
  const ciphertext = combined.subarray(0, combined.length - AES_GCM_TAG_BYTES)
  const tag = combined.subarray(combined.length - AES_GCM_TAG_BYTES)
  const nonce = buildFrameNonce(direction, seq)
  const decipher = createDecipheriv('aes-256-gcm', key, nonce)
  decipher.setAAD(buildFrameAad(direction, seq))
  decipher.setAuthTag(tag)
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8')
}

/** Encrypts binary media payload as `12B random nonce || ciphertext || 16B tag`. */
export function encryptMediaBytes(mediaKey: Buffer, mediaId: string, bytes: Uint8Array, fixedNonce?: Buffer): Buffer {
  const nonce = fixedNonce ?? randomBytes(AES_GCM_NONCE_BYTES)
  if (nonce.length !== AES_GCM_NONCE_BYTES) throw new Error('Media nonce must be 12 bytes')
  const cipher = createCipheriv('aes-256-gcm', mediaKey, nonce)
  cipher.setAAD(Buffer.from(`pig-remote-media-v1|${mediaId}`, 'utf8'))
  const encrypted = Buffer.concat([cipher.update(bytes), cipher.final()])
  const tag = cipher.getAuthTag()
  return Buffer.concat([nonce, encrypted, tag])
}

export function decryptMediaBytes(mediaKey: Buffer, mediaId: string, sealed: Uint8Array): Buffer {
  const buf = Buffer.from(sealed)
  if (buf.length < AES_GCM_NONCE_BYTES + AES_GCM_TAG_BYTES) {
    throw new Error('Encrypted media payload is truncated')
  }
  const nonce = buf.subarray(0, AES_GCM_NONCE_BYTES)
  const ciphertext = buf.subarray(AES_GCM_NONCE_BYTES, buf.length - AES_GCM_TAG_BYTES)
  const tag = buf.subarray(buf.length - AES_GCM_TAG_BYTES)
  const decipher = createDecipheriv('aes-256-gcm', mediaKey, nonce)
  decipher.setAAD(Buffer.from(`pig-remote-media-v1|${mediaId}`, 'utf8'))
  decipher.setAuthTag(tag)
  return Buffer.concat([decipher.update(ciphertext), decipher.final()])
}

/** Stateful bidirectional session cipher enforcing strictly increasing receive sequence numbers. */
export class RemoteSessionCipher {
  private sendSeq = 0
  private lastRecvSeq = 0

  constructor(
    private readonly sendKey: Buffer,
    private readonly sendDir: FrameDirection,
    private readonly recvKey: Buffer,
    private readonly recvDir: FrameDirection,
    readonly mediaKey: Buffer
  ) {}

  seal(payload: unknown): { type: 'enc'; seq: number; ct: string } {
    const seq = ++this.sendSeq
    const ct = encryptFrame(this.sendKey, this.sendDir, seq, JSON.stringify(payload))
    return { type: 'enc', seq, ct }
  }

  open<T = unknown>(seq: number, ct: string): T {
    if (!Number.isSafeInteger(seq) || seq <= this.lastRecvSeq) {
      throw new Error(`Replay or out-of-order frame sequence: ${seq} <= ${this.lastRecvSeq}`)
    }
    const plaintext = decryptFrame(this.recvKey, this.recvDir, seq, ct)
    this.lastRecvSeq = seq
    return JSON.parse(plaintext) as T
  }
}
