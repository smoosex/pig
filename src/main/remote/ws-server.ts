/**
 * Minimal, zero-dependency RFC 6455 WebSocket server over Node's `node:http` `upgrade` event.
 * Keeps Electron packaging free of native optional addons (`bufferutil`/`utf-8-validate`) while
 * supporting masked client frames, continuation fragments, ping/pong, close codes, and frame caps.
 */
import { createHash } from 'node:crypto'
import type { IncomingMessage } from 'node:http'
import type { Duplex } from 'node:stream'

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11'
const DEFAULT_MAX_PAYLOAD_BYTES = 12 * 1024 * 1024

export const enum WsOpcode {
  Continuation = 0x0,
  Text = 0x1,
  Binary = 0x2,
  Close = 0x8,
  Ping = 0x9,
  Pong = 0xa
}

export interface WsConnectionHandlers {
  onText?: (text: string) => void
  onBinary?: (data: Buffer) => void
  onClose?: (code: number, reason: string) => void
  onError?: (error: Error) => void
}

export class WsConnection {
  private buffer: Buffer = Buffer.alloc(0)
  private fragments: Buffer[] = []
  private fragmentOpcode: WsOpcode | null = null
  private fragmentBytes = 0
  private closed = false
  private handlers: WsConnectionHandlers = {}

  constructor(
    private readonly socket: Duplex,
    private readonly maxPayloadBytes = DEFAULT_MAX_PAYLOAD_BYTES
  ) {
    socket.on('data', (chunk: Buffer) => this.onData(chunk))
    socket.on('error', (error: Error) => {
      if (!this.closed) this.handlers.onError?.(error)
    })
    socket.on('close', () => {
      if (!this.closed) {
        this.closed = true
        this.handlers.onClose?.(1006, '')
      }
    })
  }

  setHandlers(handlers: WsConnectionHandlers): void {
    this.handlers = handlers
  }

  get isOpen(): boolean {
    return !this.closed && !this.socket.destroyed
  }

  sendText(text: string): void {
    if (!this.isOpen) return
    this.writeFrame(WsOpcode.Text, Buffer.from(text, 'utf8'))
  }

  sendPing(payload: Buffer = Buffer.alloc(0)): void {
    if (!this.isOpen) return
    this.writeFrame(WsOpcode.Ping, payload.subarray(0, 125))
  }

  close(code = 1000, reason = ''): void {
    if (this.closed) return
    this.closed = true
    const reasonBuf = Buffer.from(reason, 'utf8').subarray(0, 123)
    const payload = Buffer.allocUnsafe(2 + reasonBuf.length)
    payload.writeUInt16BE(code, 0)
    reasonBuf.copy(payload, 2)
    try {
      if (!this.socket.destroyed) {
        this.writeFrame(WsOpcode.Close, payload)
        this.socket.end()
        const sock = this.socket
        const forceDestroy = setTimeout(() => {
          if (!sock.destroyed) sock.destroy()
        }, 300)
        forceDestroy.unref?.()
      }
    } catch {
      // Ignore write failures on tearing-down sockets.
    }
    this.handlers.onClose?.(code, reason)
  }

  terminate(): void {
    if (!this.closed) {
      this.closed = true
      this.handlers.onClose?.(1006, '')
    }
    this.socket.destroy()
  }

  private writeFrame(opcode: WsOpcode, payload: Buffer): void {
    const len = payload.length
    let header: Buffer
    if (len < 126) {
      header = Buffer.allocUnsafe(2)
      header[0] = 0x80 | opcode
      header[1] = len
    } else if (len <= 0xffff) {
      header = Buffer.allocUnsafe(4)
      header[0] = 0x80 | opcode
      header[1] = 126
      header.writeUInt16BE(len, 2)
    } else {
      header = Buffer.allocUnsafe(10)
      header[0] = 0x80 | opcode
      header[1] = 127
      header.writeBigUInt64BE(BigInt(len), 2)
    }
    this.socket.write(Buffer.concat([header, payload]))
  }

  private onData(chunk: Buffer): void {
    if (this.closed) return
    this.buffer = this.buffer.length === 0 ? chunk : Buffer.concat([this.buffer, chunk])
    this.drainFrames()
  }

  private drainFrames(): void {
    while (!this.closed && this.buffer.length >= 2) {
      const b0 = this.buffer[0]!
      const b1 = this.buffer[1]!
      const fin = (b0 & 0x80) !== 0
      const rsv = b0 & 0x70
      const opcode = (b0 & 0x0f) as WsOpcode
      const masked = (b1 & 0x80) !== 0
      let payloadLen = b1 & 0x7f
      let offset = 2

      if (rsv !== 0) {
        this.failProtocol(1002, 'Unsupported RSV bits')
        return
      }
      // RFC 6455 §5.1: client-to-server frames MUST be masked.
      if (!masked) {
        this.failProtocol(1002, 'Unmasked client frame')
        return
      }

      if (payloadLen === 126) {
        if (this.buffer.length < offset + 2) return
        payloadLen = this.buffer.readUInt16BE(offset)
        offset += 2
      } else if (payloadLen === 127) {
        if (this.buffer.length < offset + 8) return
        const bigLen = this.buffer.readBigUInt64BE(offset)
        if (bigLen > BigInt(this.maxPayloadBytes)) {
          this.failProtocol(1009, 'Frame payload too large')
          return
        }
        payloadLen = Number(bigLen)
        offset += 8
      }

      if (payloadLen > this.maxPayloadBytes) {
        this.failProtocol(1009, 'Frame payload too large')
        return
      }

      const isControl = (opcode & 0x08) !== 0
      if (isControl && (!fin || payloadLen > 125)) {
        this.failProtocol(1002, 'Invalid control frame')
        return
      }

      const frameSize = offset + 4 + payloadLen
      if (this.buffer.length < frameSize) return

      const maskKey = this.buffer.subarray(offset, offset + 4)
      offset += 4
      const payload = Buffer.allocUnsafe(payloadLen)
      for (let i = 0; i < payloadLen; i++) {
        payload[i] = this.buffer[offset + i]! ^ maskKey[i & 3]!
      }
      this.buffer = this.buffer.subarray(frameSize)
      this.handleFrame(fin, opcode, payload)
    }
  }

  private handleFrame(fin: boolean, opcode: WsOpcode, payload: Buffer): void {
    if (opcode === WsOpcode.Ping) {
      if (this.isOpen) this.writeFrame(WsOpcode.Pong, payload)
      return
    }
    if (opcode === WsOpcode.Pong) return
    if (opcode === WsOpcode.Close) {
      const code = payload.length >= 2 ? payload.readUInt16BE(0) : 1000
      const reason = payload.length > 2 ? payload.subarray(2).toString('utf8') : ''
      this.close(code, reason)
      return
    }

    if (opcode === WsOpcode.Continuation) {
      if (this.fragmentOpcode === null) {
        this.failProtocol(1002, 'Unexpected continuation frame')
        return
      }
      this.fragmentBytes += payload.length
      if (this.fragmentBytes > this.maxPayloadBytes) {
        this.failProtocol(1009, 'Fragmented message too large')
        return
      }
      this.fragments.push(payload)
      if (fin) {
        const full = Buffer.concat(this.fragments)
        const finalOpcode = this.fragmentOpcode
        this.fragments = []
        this.fragmentOpcode = null
        this.fragmentBytes = 0
        this.dispatchMessage(finalOpcode, full)
      }
      return
    }

    if (opcode !== WsOpcode.Text && opcode !== WsOpcode.Binary) {
      this.failProtocol(1002, `Unsupported opcode ${opcode}`)
      return
    }

    if (this.fragmentOpcode !== null) {
      this.failProtocol(1002, 'Interleaved data frame')
      return
    }

    if (!fin) {
      this.fragmentOpcode = opcode
      this.fragments = [payload]
      this.fragmentBytes = payload.length
      return
    }

    this.dispatchMessage(opcode, payload)
  }

  private dispatchMessage(opcode: WsOpcode, payload: Buffer): void {
    if (opcode === WsOpcode.Text) {
      this.handlers.onText?.(payload.toString('utf8'))
    } else if (opcode === WsOpcode.Binary) {
      this.handlers.onBinary?.(payload)
    }
  }

  private failProtocol(code: number, message: string): void {
    this.handlers.onError?.(new Error(message))
    this.close(code, message)
  }
}

export function acceptWebSocketUpgrade(
  req: IncomingMessage,
  socket: Duplex,
  head: Buffer,
  maxPayloadBytes = DEFAULT_MAX_PAYLOAD_BYTES
): WsConnection | null {
  const upgrade = req.headers.upgrade
  const version = req.headers['sec-websocket-version']
  const key = req.headers['sec-websocket-key']

  if (
    typeof upgrade !== 'string' ||
    upgrade.toLowerCase() !== 'websocket' ||
    version !== '13' ||
    typeof key !== 'string' ||
    !key.trim()
  ) {
    socket.write('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n')
    socket.destroy()
    return null
  }

  const accept = createHash('sha1').update(`${key.trim()}${WS_GUID}`).digest('base64')
  socket.write(
    'HTTP/1.1 101 Switching Protocols\r\n' +
    'Upgrade: websocket\r\n' +
    'Connection: Upgrade\r\n' +
    `Sec-WebSocket-Accept: ${accept}\r\n` +
    '\r\n'
  )

  const conn = new WsConnection(socket, maxPayloadBytes)
  if (head.length > 0) {
    socket.unshift(head)
  }
  return conn
}
