/**
 * LAN / Tailscale IPv4 endpoint discovery and zero-dependency macOS Bonjour (`_pig-remote._tcp`)
 * advertisement via the system `dns-sd` utility.
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { networkInterfaces, type NetworkInterfaceInfo } from 'node:os'

export const REMOTE_BONJOUR_TYPE = '_pig-remote._tcp'

const VIRTUAL_INTERFACE_RE = /^(utun|tun|tap|bridge|awdl|llw|docker|veth|vmnet|feth|anpi|lo|gif|stf)/i

function parseIpv4(address: string): [number, number, number, number] | null {
  const parts = address.split('.')
  if (parts.length !== 4) return null
  const nums = parts.map(Number)
  if (nums.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null
  return nums as [number, number, number, number]
}

function isTailscaleIp(octets: [number, number, number, number]): boolean {
  // Tailscale CGNAT range: 100.64.0.0/10
  return octets[0] === 100 && octets[1] >= 64 && octets[1] <= 127
}

function isRfc1918Private(octets: [number, number, number, number]): boolean {
  if (octets[0] === 10) return true
  if (octets[0] === 172 && octets[1] >= 16 && octets[1] <= 31) return true
  if (octets[0] === 192 && octets[1] === 168) return true
  return false
}

function isBenchmarkFakeTun(octets: [number, number, number, number]): boolean {
  // RFC 2544 (198.18.0.0/15): used by Clash / Surge / Mihomo fake-IP TUN adapters.
  return octets[0] === 198 && (octets[1] === 18 || octets[1] === 19)
}

function interfaceRank(name: string, octets: [number, number, number, number]): number | null {
  if (isBenchmarkFakeTun(octets)) return null
  if (octets[0] === 127 || octets[0] === 0 || octets[0] >= 224) return null
  if (octets[0] === 169 && octets[1] === 254) return null

  if (isTailscaleIp(octets)) return 2
  if (VIRTUAL_INTERFACE_RE.test(name)) return null
  if (!isRfc1918Private(octets)) return null
  if (/^(en0|en1|wlan|wi-?fi)/i.test(name)) return 0
  return 1
}

/**
 * Pure selector over `os.networkInterfaces()` output keeping only reachable RFC 1918 LAN
 * addresses (excluding proxy TUN / bridge / VM virtual adapters) and Tailscale CGNAT addresses.
 */
export function selectReachableRemoteEndpoints(
  ifaces: NodeJS.Dict<NetworkInterfaceInfo[]>,
  port: number
): string[] {
  if (port <= 0) return []
  const candidates: Array<{ address: string; rank: number }> = []
  const seen = new Set<string>()

  for (const [name, entries] of Object.entries(ifaces)) {
    if (!entries) continue
    for (const entry of entries) {
      if (entry.internal || entry.family !== 'IPv4') continue
      if (seen.has(entry.address)) continue
      const octets = parseIpv4(entry.address)
      if (!octets) continue
      const rank = interfaceRank(name, octets)
      if (rank === null) continue
      seen.add(entry.address)
      candidates.push({ address: entry.address, rank })
    }
  }

  candidates.sort((a, b) => a.rank - b.rank || a.address.localeCompare(b.address))
  return candidates.map((item) => `ws://${item.address}:${port}/v1/ws`)
}

export function discoverRemoteEndpoints(port: number): string[] {
  return selectReachableRemoteEndpoints(networkInterfaces(), port)
}

export class BonjourAdvertiser {
  private child: ChildProcess | null = null

  start(name: string, port: number, hostId: string): void {
    this.stop()
    if (process.platform !== 'darwin' || port <= 0) return
    const safeName = name.replace(/[^\w .-]/g, '').trim().slice(0, 48) || 'Pig'
    try {
      const child = spawn(
        '/usr/bin/dns-sd',
        ['-R', safeName, REMOTE_BONJOUR_TYPE, 'local.', String(port), `v=1`, `hostId=${hostId}`],
        { stdio: 'ignore' }
      )
      child.on('error', () => {
        if (this.child === child) this.child = null
      })
      child.on('exit', () => {
        if (this.child === child) this.child = null
      })
      this.child = child
    } catch {
      this.child = null
    }
  }

  stop(): void {
    if (!this.child) return
    const current = this.child
    this.child = null
    try {
      current.kill('SIGTERM')
    } catch {
      // Ignore exit races.
    }
  }
}
