/**
 * Atomic, fail-fast persistence for Pig Remote Gateway host identity, settings, and paired devices.
 * Corrupt JSON throws instead of overwriting existing credentials or trust records with defaults.
 */
import { randomUUID } from 'node:crypto'
import { mkdir, readFile } from 'node:fs/promises'
import { hostname } from 'node:os'
import { join } from 'node:path'
import { REMOTE_DEFAULT_PORT, type RemoteDevicePlatform } from '../../shared/remote-protocol'
import { writeFileAtomic } from '../atomic-write'
import { pigDir } from '../pig-dir'
import { generateX25519KeyPair } from './crypto'

export interface RemoteHostState {
  version: 1
  enabled: boolean
  keepAwake: boolean
  port: number
  hostId: string
  hostName: string
  hostPubKey: string
  hostPrivKey: string
  relayUrl?: string
  createdAt: number
  updatedAt: number
}

export interface StoredRemoteDevice {
  deviceId: string
  deviceName: string
  platform: RemoteDevicePlatform
  clientPubKey: string
  pairedAt: number
  lastSeenAt: number
}

interface StoredDeviceLedger {
  version: 1
  devices: StoredRemoteDevice[]
}

function defaultHostName(): string {
  const raw = hostname().replace(/\.local$/i, '').trim()
  return raw || 'Pig Desktop'
}

function isErrno(error: unknown, code: string): boolean {
  return typeof error === 'object' && error !== null && (error as NodeJS.ErrnoException).code === code
}

function validateHostState(raw: unknown): RemoteHostState {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('Invalid remote host state: expected object')
  }
  const r = raw as Record<string, unknown>
  if (
    r.version !== 1 ||
    typeof r.enabled !== 'boolean' ||
    typeof r.keepAwake !== 'boolean' ||
    typeof r.port !== 'number' || !Number.isInteger(r.port) || r.port < 0 || r.port > 65535 ||
    typeof r.hostId !== 'string' || !r.hostId.trim() ||
    typeof r.hostName !== 'string' || !r.hostName.trim() ||
    typeof r.hostPubKey !== 'string' || !r.hostPubKey.trim() ||
    typeof r.hostPrivKey !== 'string' || !r.hostPrivKey.trim() ||
    typeof r.createdAt !== 'number' ||
    typeof r.updatedAt !== 'number'
  ) {
    throw new Error('Invalid remote host state schema')
  }
  return {
    version: 1,
    enabled: r.enabled,
    keepAwake: r.keepAwake,
    port: r.port,
    hostId: r.hostId,
    hostName: r.hostName,
    hostPubKey: r.hostPubKey,
    hostPrivKey: r.hostPrivKey,
    ...(typeof r.relayUrl === 'string' && r.relayUrl.trim() ? { relayUrl: r.relayUrl.trim() } : {}),
    createdAt: r.createdAt,
    updatedAt: r.updatedAt
  }
}

function validateDeviceLedger(raw: unknown): StoredDeviceLedger {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('Invalid remote devices ledger: expected object')
  }
  const r = raw as Record<string, unknown>
  if (r.version !== 1 || !Array.isArray(r.devices)) {
    throw new Error('Invalid remote devices ledger schema')
  }
  const devices: StoredRemoteDevice[] = []
  for (const item of r.devices) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new Error('Invalid remote device entry')
    }
    const d = item as Record<string, unknown>
    if (
      typeof d.deviceId !== 'string' || !d.deviceId.trim() ||
      typeof d.deviceName !== 'string' || !d.deviceName.trim() ||
      (d.platform !== 'ios' && d.platform !== 'android' && d.platform !== 'other') ||
      typeof d.clientPubKey !== 'string' || !d.clientPubKey.trim() ||
      typeof d.pairedAt !== 'number' ||
      typeof d.lastSeenAt !== 'number'
    ) {
      throw new Error('Invalid remote device entry schema')
    }
    devices.push({
      deviceId: d.deviceId,
      deviceName: d.deviceName,
      platform: d.platform,
      clientPubKey: d.clientPubKey,
      pairedAt: d.pairedAt,
      lastSeenAt: d.lastSeenAt
    })
  }
  return { version: 1, devices }
}

export class RemoteStore {
  private readonly dir: string
  private readonly statePath: string
  private readonly devicesPath: string
  private queue: Promise<unknown> = Promise.resolve()

  constructor(baseDir?: string) {
    this.dir = baseDir ?? join(pigDir(), 'remote')
    this.statePath = join(this.dir, 'state.json')
    this.devicesPath = join(this.dir, 'devices.json')
  }

  private enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.queue.then(fn, fn)
    this.queue = next.then(() => undefined, () => undefined)
    return next
  }

  private async ensureDir(): Promise<void> {
    await mkdir(this.dir, { recursive: true, mode: 0o700 })
  }

  async readState(): Promise<RemoteHostState | null> {
    try {
      const content = await readFile(this.statePath, 'utf8')
      return validateHostState(JSON.parse(content))
    } catch (error) {
      if (isErrno(error, 'ENOENT')) return null
      throw error
    }
  }

  async ensureState(): Promise<RemoteHostState> {
    return this.enqueue(async () => {
      const existing = await this.readState()
      if (existing) return existing
      await this.ensureDir()
      const keys = generateX25519KeyPair()
      const now = Date.now()
      const fresh: RemoteHostState = {
        version: 1,
        enabled: false,
        keepAwake: false,
        port: REMOTE_DEFAULT_PORT,
        hostId: randomUUID(),
        hostName: defaultHostName(),
        hostPubKey: keys.publicKey,
        hostPrivKey: keys.privateKey,
        createdAt: now,
        updatedAt: now
      }
      await writeFileAtomic(this.statePath, `${JSON.stringify(fresh, null, 2)}\n`)
      return fresh
    })
  }

  async updateState(mutate: (current: RemoteHostState) => RemoteHostState): Promise<RemoteHostState> {
    return this.enqueue(async () => {
      const existing = await this.readState()
      let base = existing
      if (!base) {
        await this.ensureDir()
        const keys = generateX25519KeyPair()
        const now = Date.now()
        base = {
          version: 1,
          enabled: false,
          keepAwake: false,
          port: REMOTE_DEFAULT_PORT,
          hostId: randomUUID(),
          hostName: defaultHostName(),
          hostPubKey: keys.publicKey,
          hostPrivKey: keys.privateKey,
          createdAt: now,
          updatedAt: now
        }
      }
      const next = validateHostState({ ...mutate(base), updatedAt: Date.now() })
      await this.ensureDir()
      await writeFileAtomic(this.statePath, `${JSON.stringify(next, null, 2)}\n`)
      return next
    })
  }

  async listDevices(): Promise<StoredRemoteDevice[]> {
    try {
      const content = await readFile(this.devicesPath, 'utf8')
      return validateDeviceLedger(JSON.parse(content)).devices
    } catch (error) {
      if (isErrno(error, 'ENOENT')) return []
      throw error
    }
  }

  async addDevice(
    input: Omit<StoredRemoteDevice, 'deviceId' | 'pairedAt' | 'lastSeenAt'> & { replaceDeviceId?: string }
  ): Promise<StoredRemoteDevice> {
    return this.enqueue(async () => {
      const devices = await this.listDevices()
      const now = Date.now()
      const sanitizedName = input.deviceName.trim().slice(0, 80) || 'iPhone'
      const filtered = devices.filter(
        (d) =>
          (input.replaceDeviceId ? d.deviceId !== input.replaceDeviceId : true) &&
          d.clientPubKey !== input.clientPubKey
      )
      const device: StoredRemoteDevice = {
        deviceId: randomUUID(),
        deviceName: sanitizedName,
        platform: input.platform,
        clientPubKey: input.clientPubKey,
        pairedAt: now,
        lastSeenAt: now
      }
      filtered.push(device)
      await this.ensureDir()
      await writeFileAtomic(this.devicesPath, `${JSON.stringify({ version: 1, devices: filtered }, null, 2)}\n`)
      return device
    })
  }

  async touchDevice(deviceId: string): Promise<void> {
    return this.enqueue(async () => {
      const devices = await this.listDevices()
      const target = devices.find((d) => d.deviceId === deviceId)
      if (!target) return
      target.lastSeenAt = Date.now()
      await this.ensureDir()
      await writeFileAtomic(this.devicesPath, `${JSON.stringify({ version: 1, devices }, null, 2)}\n`)
    })
  }

  async removeDevice(deviceId: string): Promise<boolean> {
    return this.enqueue(async () => {
      const devices = await this.listDevices()
      const next = devices.filter((d) => d.deviceId !== deviceId)
      if (next.length === devices.length) return false
      await this.ensureDir()
      await writeFileAtomic(this.devicesPath, `${JSON.stringify({ version: 1, devices: next }, null, 2)}\n`)
      return true
    })
  }
}
