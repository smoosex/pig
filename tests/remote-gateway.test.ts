import { afterEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { SessionControls, SessionModelInfo, ThinkingLevel } from '../src/shared/api'
import type { BotEvent, BotMirroredApproval, BotSnapshot, BotTask, BotTimelineItem } from '../src/shared/bot'
import {
  decodePairingUri,
  REMOTE_PROTOCOL_VERSION,
  type RemoteAuthOkFrame,
  type RemoteBotSnapshot,
  type RemoteEncryptedFrame,
  type RemoteServerEnvelope
} from '../src/shared/remote-protocol'
import {
  computeAuthInitProof,
  computeHostOkProof,
  computePairInitProof,
  decryptMediaBytes,
  deriveSessionKeys,
  generateX25519KeyPair,
  randomTokenBase64Url,
  RemoteSessionCipher,
  safeEqualBase64Url,
  x25519SharedSecret
} from '../src/main/remote/crypto'
import { RemoteGateway, type RemoteBotServiceLike } from '../src/main/remote/gateway'
import { selectReachableRemoteEndpoints } from '../src/main/remote/network'
import { RemoteStore } from '../src/main/remote/store'

const tempDirs: string[] = []
function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'pig-remote-test-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    rmSync(dir, { recursive: true, force: true })
  }
})

function createMockBot(imageFilePath: string) {
  const listeners = new Set<(event: BotEvent) => void>()
  const timeline: BotTimelineItem[] = [
    {
      id: 'msg-1',
      kind: 'user',
      text: 'Check this screenshot',
      images: [{ mimeType: 'image/png', data: Buffer.from('user-inline-png-bytes').toString('base64') }],
      createdAt: 1000
    },
    {
      id: 'msg-2',
      kind: 'assistant',
      messageType: 'delivery',
      content: 'Done! See attached output.',
      taskIds: ['task-1'],
      attachments: [{ path: imageFilePath, name: 'preview.png', exists: true, size: 17 }],
      createdAt: 2000
    }
  ]

  let approvals: BotMirroredApproval[] = [
    {
      requestId: 'pi-req-1',
      sessionId: 'sess-1',
      taskId: 'task-1',
      taskTitle: 'Fix login redirect',
      projectName: 'pig',
      summary: 'Run bun test',
      kind: 'Command approval',
      createdAt: 3000
    },
    {
      requestId: 'ext-req-1',
      sessionId: 'ext:codex:thread-1',
      source: 'external',
      externalRequest: {
        requestId: 'ext-req-1',
        tabId: 'ext:codex:thread-1',
        title: 'Write src/app.ts',
        description: 'Apply patch to src/app.ts',
        options: [
          { optionId: 'allow-once', name: 'Allow once', kind: 'allow_once' },
          { optionId: 'reject', name: 'Deny', kind: 'reject_once' }
        ]
      },
      taskId: 'task-1',
      taskTitle: 'Fix login redirect',
      projectName: 'pig',
      summary: 'Write src/app.ts',
      createdAt: 3100
    }
  ]

  const tasks: BotTask[] = [
    {
      taskId: 'task-1',
      title: 'Fix login redirect',
      summary: 'Updating redirect handler',
      intent: 'Fix redirect',
      projectCwd: '/Users/dev/pig',
      mode: 'write',
      executor: 'codex',
      workspace: { kind: 'worktree', cwd: '/Users/dev/.pig/worktrees/pig/bot-abc', branch: 'bot/fix-login-abc' },
      status: 'blocked_approval',
      runs: [],
      delivery: { state: 'pending' },
      createdAt: 1500,
      updatedAt: 3100
    }
  ]

  const externalReplies: Array<{ tabId: string; requestId: string; optionId: string | null }> = []
  const stoppedTasks: string[] = []
  let currentModel: SessionModelInfo = {
    provider: 'anthropic',
    providerName: 'Anthropic',
    id: 'claude-sonnet',
    name: 'Claude Sonnet',
    contextWindow: 200_000,
    reasoning: true,
    thinkingLevels: ['off', 'low', 'medium', 'high']
  }
  let currentThinking: ThinkingLevel = 'medium'
  const makeControls = (): SessionControls => ({
    model: currentModel,
    thinkingLevel: currentThinking,
    thinkingLevels: ['off', 'low', 'medium', 'high'],
    contextUsage: null,
    followUpMessages: [],
    steeringMessages: []
  })

  const bot: RemoteBotServiceLike = {
    async getSnapshot(): Promise<BotSnapshot> {
      return {
        eventCursor: 5,
        state: {
          version: 1,
          sessionId: 'bot-sess',
          cwd: '/tmp/bot',
          lastSurface: 'bot',
          avatar: 'clover',
          archivedSessions: [],
          createdAt: 1000,
          updatedAt: 2000
        },
        timeline: [...timeline],
        timelineStart: 0,
        timelineTotal: timeline.length,
        tasks: [...tasks],
        taskProgress: {},
        streaming: false,
        unreadCount: 0,
        approvals: [...approvals],
        controls: makeControls(),
        permissionMode: 'full-access'
      }
    },
    async getTimelinePage({ before, limit = 60 }) {
      const end = Math.min(before, timeline.length)
      const start = Math.max(0, end - limit)
      return { items: timeline.slice(start, end), start, total: timeline.length }
    },
    async sendMessage(input) {
      const item: BotTimelineItem = {
        id: `msg-${timeline.length + 1}`,
        kind: 'user',
        text: input.text,
        ...(input.images ? { images: input.images } : {}),
        createdAt: Date.now()
      }
      timeline.push(item)
      for (const l of listeners) l({ type: 'timeline_item', item })
      return item
    },
    async toggleUserReaction(_messageId, emoji) {
      return [{ emoji, actor: 'user', createdAt: Date.now() }]
    },
    async retryLastMessage() {
      return timeline.at(-1) ?? null
    },
    async abortCurrentTurn() {},
    async stopTask(taskId) {
      stoppedTasks.push(taskId)
      const t = tasks.find((item) => item.taskId === taskId) ?? null
      if (t) t.status = 'stopped'
      return t
    },
    async setModel(provider, id) {
      currentModel = { ...currentModel, provider, providerName: provider, id, name: id }
      return makeControls()
    },
    async setThinking(level) {
      currentThinking = level
      return makeControls()
    },
    async replyExternalApproval(tabId, requestId, optionId) {
      externalReplies.push({ tabId, requestId, optionId })
      approvals = approvals.filter((a) => a.requestId !== requestId)
      for (const l of listeners) l({ type: 'approvals_changed', approvals: [...approvals] })
    },
    subscribe(listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    }
  }

  return {
    bot,
    externalReplies,
    stoppedTasks,
    emit(event: BotEvent) {
      for (const l of listeners) l(event)
    },
    resolvePiApproval(id: string) {
      approvals = approvals.filter((a) => a.requestId !== id)
      for (const l of listeners) l({ type: 'approvals_changed', approvals: [...approvals] })
    }
  }
}

class TestRemoteClient {
  private ws!: WebSocket
  private queue: string[] = []
  private waiters: Array<(msg: string) => void> = []
  private closedResolve!: (code: number) => void
  readonly closed: Promise<number>

  constructor(private readonly url: string) {
    this.closed = new Promise((resolve) => { this.closedResolve = resolve })
  }

  async connect(): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      const ws = new WebSocket(this.url)
      this.ws = ws
      ws.addEventListener('open', () => resolve(), { once: true })
      ws.addEventListener('error', () => reject(new Error('WebSocket connect failed')), { once: true })
      ws.addEventListener('message', (ev) => {
        const text = typeof ev.data === 'string' ? ev.data : Buffer.from(ev.data as ArrayBuffer).toString('utf8')
        const waiter = this.waiters.shift()
        if (waiter) waiter(text)
        else this.queue.push(text)
      })
      ws.addEventListener('close', (ev) => {
        this.closedResolve(ev.code)
      })
    })
  }

  sendJson(obj: unknown): void {
    this.ws.send(JSON.stringify(obj))
  }

  nextJson<T = unknown>(): Promise<T> {
    if (this.queue.length > 0) {
      return Promise.resolve(JSON.parse(this.queue.shift()!) as T)
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Timed out waiting for WS message')), 3000)
      this.waiters.push((raw) => {
        clearTimeout(timer)
        resolve(JSON.parse(raw) as T)
      })
    })
  }

  close(): void {
    this.ws.close()
  }
}

describe('RemoteGateway end-to-end', () => {
  test('pairs via one-time QR, runs E2EE Bot RPC + approvals + encrypted media, reconnects, and revokes', async () => {
    const dir = makeTempDir()
    const imgPath = join(dir, 'preview.png')
    writeFileSync(imgPath, Buffer.from('disk-preview-png!'))

    const mockBot = createMockBot(imgPath)
    const piReplies: Array<{ id: string; value: string | null; reason?: string }> = []
    const store = new RemoteStore(join(dir, 'remote'))
    await store.updateState((s) => ({ ...s, port: 0 }))

    const gateway = new RemoteGateway({
      store,
      getBotService: async () => mockBot.bot,
      listPendingApprovals: async () => [{
        id: 'pi-req-1',
        owner: 'sess-1',
        title: 'Command approval',
        message: 'Run bun test',
        options: ['Allow once', 'Allow for session', 'Deny'],
        createdAt: 3000
      }],
      replyPendingApproval: async (id, value, reason) => {
        piReplies.push({ id, value, reason })
        mockBot.resolvePiApproval(id)
        return true
      },
      getModelCatalog: async () => ({
        models: [
          { provider: 'anthropic', providerName: 'Anthropic', id: 'claude-sonnet', name: 'Claude Sonnet', contextWindow: 200_000, reasoning: true, thinkingLevels: ['off', 'low', 'medium', 'high'] },
          { provider: 'openai', providerName: 'OpenAI', id: 'gpt-5', name: 'GPT-5', contextWindow: 200_000, reasoning: true, thinkingLevels: ['off', 'low', 'medium', 'high'] }
        ],
        revision: 1,
        refreshing: false
      }),
      getScopedModels: async () => ({
        patterns: ['anthropic/claude-sonnet'],
        selections: [],
        missingProviderPatterns: [],
        models: [
          { provider: 'anthropic', providerName: 'Anthropic', id: 'claude-sonnet', name: 'Claude Sonnet', contextWindow: 200_000, reasoning: true, thinkingLevels: ['off', 'low', 'medium', 'high'] }
        ],
        warnings: []
      }),
      discoverEndpoints: (port) => [`ws://127.0.0.1:${port}/v1/ws`],
      bindHost: '127.0.0.1',
      advertiseBonjour: false,
      managePowerSave: false
    })

    try {
      const pairing = await gateway.createPairing()
      const decoded = decodePairingUri(pairing.uri)
      expect(decoded).not.toBeNull()
      const wsUrl = decoded!.endpoints[0]!
      const port = gateway.getListeningPort()
      expect(port).toBeGreaterThan(0)

      // Health endpoint
      const healthRes = await fetch(`http://127.0.0.1:${port}/v1/health`)
      expect(healthRes.status).toBe(200)
      const healthJson = await healthRes.json() as { ok: boolean; hostId: string }
      expect(healthJson.ok).toBe(true)
      expect(healthJson.hostId).toBe(decoded!.hostId)

      // 1. Pair client over real WebSocket
      const clientKeysStatic = generateX25519KeyPair()
      const clientEph1 = generateX25519KeyPair()
      const clientNonce1 = randomTokenBase64Url(16)
      const client1 = new TestRemoteClient(wsUrl)
      await client1.connect()
      client1.sendJson({
        type: 'pair_init',
        v: REMOTE_PROTOCOL_VERSION,
        pairId: decoded!.pairId,
        deviceName: 'Smoose iPhone',
        platform: 'ios',
        clientPubKey: clientKeysStatic.publicKey,
        clientEphPubKey: clientEph1.publicKey,
        clientNonce: clientNonce1,
        proof: computePairInitProof({
          pairSecret: decoded!.pairSecret,
          hostId: decoded!.hostId,
          pairId: decoded!.pairId,
          clientPubKey: clientKeysStatic.publicKey,
          clientEphPubKey: clientEph1.publicKey,
          clientNonce: clientNonce1
        })
      })

      const authOk = await client1.nextJson<RemoteAuthOkFrame>()
      expect(authOk.type).toBe('auth_ok')
      expect(authOk.hostId).toBe(decoded!.hostId)

      const dhStatic = x25519SharedSecret(clientKeysStatic.privateKey, decoded!.hostPubKey)
      const dhEph1 = x25519SharedSecret(clientEph1.privateKey, authOk.hostEphPubKey)
      const keys1 = deriveSessionKeys({
        dhStatic,
        dhEphemeral: dhEph1,
        clientNonce: clientNonce1,
        hostNonce: authOk.hostNonce,
        hostId: decoded!.hostId,
        deviceId: authOk.deviceId
      })
      const expectedHostProof = computeHostOkProof({
        s2cKey: keys1.s2cKey,
        hostId: decoded!.hostId,
        deviceId: authOk.deviceId,
        clientEphPubKey: clientEph1.publicKey,
        hostEphPubKey: authOk.hostEphPubKey,
        clientNonce: clientNonce1,
        hostNonce: authOk.hostNonce
      })
      expect(safeEqualBase64Url(expectedHostProof, authOk.hostProof)).toBe(true)

      const cipher1 = new RemoteSessionCipher(keys1.c2sKey, 'c2s', keys1.s2cKey, 's2c', keys1.mediaKey)

      // Pairing QR is single-use: second attempt with same pairId fails
      const rogue = new TestRemoteClient(wsUrl)
      await rogue.connect()
      rogue.sendJson({
        type: 'pair_init',
        v: REMOTE_PROTOCOL_VERSION,
        pairId: decoded!.pairId,
        deviceName: 'Rogue',
        platform: 'ios',
        clientPubKey: clientKeysStatic.publicKey,
        clientEphPubKey: clientEph1.publicKey,
        clientNonce: clientNonce1,
        proof: 'bad'
      })
      const rogueResp = await rogue.nextJson<{ type: string; code: string }>()
      expect(rogueResp.type).toBe('auth_error')
      expect(rogueResp.code).toBe('PAIRING_NOT_ACTIVE')
      rogue.close()

      // 2. Fetch Bot snapshot via E2EE RPC
      client1.sendJson(cipher1.seal({ kind: 'req', id: 'r1', method: 'bot.getSnapshot' }))
      const snapFrame = await client1.nextJson<RemoteEncryptedFrame>()
      const snapEnv = cipher1.open<RemoteServerEnvelope>(snapFrame.seq, snapFrame.ct)
      expect(snapEnv.kind).toBe('res')
      if (snapEnv.kind !== 'res' || !snapEnv.ok) throw new Error('Expected ok response')
      const snapshot = snapEnv.data as RemoteBotSnapshot
      expect(snapshot.timeline.length).toBe(2)
      expect(snapshot.approvals.length).toBe(2)
      expect(snapshot.approvals[0]!.options.map((o) => o.label)).toEqual(['Allow once', 'Allow for session', 'Deny'])
      expect(snapshot.approvals[1]!.source).toBe('external')

      // 3. Download & decrypt both inline user image and disk assistant image attachment
      const userItem = snapshot.timeline[0]!
      const assistantItem = snapshot.timeline[1]!
      expect(userItem.kind).toBe('user')
      expect(assistantItem.kind).toBe('assistant')
      const inlineMediaId = userItem.kind === 'user' ? userItem.images![0]!.id : ''
      const fileMediaId = assistantItem.kind === 'assistant' ? assistantItem.attachments![0]!.media!.id : ''

      // Unauthenticated request fails
      const unauthMedia = await fetch(`http://127.0.0.1:${port}/v1/media/${fileMediaId}`)
      expect(unauthMedia.status).toBe(401)

      const inlineRes = await fetch(`http://127.0.0.1:${port}/v1/media/${inlineMediaId}`, {
        headers: { Authorization: `Bearer ${authOk.sessionToken}` }
      })
      expect(inlineRes.status).toBe(200)
      expect(inlineRes.headers.get('x-pig-media-enc')).toBe('aes-256-gcm')
      const inlinePlain = decryptMediaBytes(keys1.mediaKey, inlineMediaId, new Uint8Array(await inlineRes.arrayBuffer()))
      expect(inlinePlain.toString('utf8')).toBe('user-inline-png-bytes')

      const fileRes = await fetch(`http://127.0.0.1:${port}/v1/media/${fileMediaId}`, {
        headers: { Authorization: `Bearer ${authOk.sessionToken}` }
      })
      expect(fileRes.status).toBe(200)
      const filePlain = decryptMediaBytes(keys1.mediaKey, fileMediaId, new Uint8Array(await fileRes.arrayBuffer()))
      expect(filePlain.toString('utf8')).toBe('disk-preview-png!')

      // 3b. Fetch media via encrypted WS RPC (`bot.getMedia`) for Tailscale/Relay ATS-free clients
      client1.sendJson(cipher1.seal({
        kind: 'req',
        id: 'r-media',
        method: 'bot.getMedia',
        params: { mediaId: fileMediaId }
      }))
      const mediaFrame = await client1.nextJson<RemoteEncryptedFrame>()
      const mediaEnv = cipher1.open<RemoteServerEnvelope>(mediaFrame.seq, mediaFrame.ct)
      expect(mediaEnv.kind).toBe('res')
      if (mediaEnv.kind !== 'res' || !mediaEnv.ok) throw new Error('Expected ok bot.getMedia response')
      const mediaData = mediaEnv.data as { mimeType: string; data: string }
      expect(mediaData.mimeType).toBe('image/png')
      expect(Buffer.from(mediaData.data, 'base64').toString('utf8')).toBe('disk-preview-png!')

      // 3c. List models returns full catalog alongside desktop scoped model keys
      client1.sendJson(cipher1.seal({ kind: 'req', id: 'r-models', method: 'bot.listModels' }))
      const modelsFrame = await client1.nextJson<RemoteEncryptedFrame>()
      const modelsEnv = cipher1.open<RemoteServerEnvelope>(modelsFrame.seq, modelsFrame.ct)
      expect(modelsEnv.kind).toBe('res')
      if (modelsEnv.kind !== 'res' || !modelsEnv.ok) throw new Error('Expected ok bot.listModels response')
      const modelsRes = modelsEnv.data as { models: unknown[]; scopedKeys: string[]; hasScope: boolean }
      expect(modelsRes.models.length).toBe(2)
      expect(modelsRes.hasScope).toBe(true)
      expect(modelsRes.scopedKeys).toEqual(['anthropic/claude-sonnet'])

      // 4. Reply to both Pi and External mirrored approvals
      client1.sendJson(cipher1.seal({
        kind: 'req',
        id: 'r2',
        method: 'bot.replyApproval',
        params: { requestId: 'pi-req-1', sessionId: 'sess-1', source: 'pi', choice: 'Allow once' }
      }))
      // Wait for event + res in either order
      const m1 = await client1.nextJson<RemoteEncryptedFrame>()
      const m2 = await client1.nextJson<RemoteEncryptedFrame>()
      const envs = [cipher1.open<RemoteServerEnvelope>(m1.seq, m1.ct), cipher1.open<RemoteServerEnvelope>(m2.seq, m2.ct)]
      expect(envs.some((e) => e.kind === 'res' && e.id === 'r2' && e.ok)).toBe(true)
      expect(envs.some((e) => e.kind === 'event' && e.event.kind === 'bot' && e.event.event.type === 'approvals_changed')).toBe(true)
      expect(piReplies).toEqual([{ id: 'pi-req-1', value: 'Allow once', reason: undefined }])

      client1.sendJson(cipher1.seal({
        kind: 'req',
        id: 'r3',
        method: 'bot.replyApproval',
        params: { requestId: 'ext-req-1', sessionId: 'ext:codex:thread-1', source: 'external', choice: 'allow-once' }
      }))
      const m3 = await client1.nextJson<RemoteEncryptedFrame>()
      const m4 = await client1.nextJson<RemoteEncryptedFrame>()
      const envs2 = [cipher1.open<RemoteServerEnvelope>(m3.seq, m3.ct), cipher1.open<RemoteServerEnvelope>(m4.seq, m4.ct)]
      expect(envs2.some((e) => e.kind === 'res' && e.id === 'r3' && e.ok)).toBe(true)
      expect(mockBot.externalReplies).toEqual([{ tabId: 'ext:codex:thread-1', requestId: 'ext-req-1', optionId: 'allow-once' }])

      // 5. Disconnect and reconnect as returning device (`auth_init`)
      client1.close()
      await client1.closed

      const clientEph2 = generateX25519KeyPair()
      const clientNonce2 = randomTokenBase64Url(16)
      const client2 = new TestRemoteClient(wsUrl)
      await client2.connect()
      client2.sendJson({
        type: 'auth_init',
        v: REMOTE_PROTOCOL_VERSION,
        deviceId: authOk.deviceId,
        clientEphPubKey: clientEph2.publicKey,
        clientNonce: clientNonce2,
        proof: computeAuthInitProof({
          staticSharedSecret: dhStatic,
          hostId: decoded!.hostId,
          deviceId: authOk.deviceId,
          clientEphPubKey: clientEph2.publicKey,
          clientNonce: clientNonce2
        })
      })
      const authOk2 = await client2.nextJson<RemoteAuthOkFrame>()
      expect(authOk2.type).toBe('auth_ok')
      expect(authOk2.deviceId).toBe(authOk.deviceId)

      // 5b. Re-pairing the same physical phone with replaceDeviceId replaces the old record cleanly
      const pairing2 = await gateway.createPairing()
      const decoded2 = decodePairingUri(pairing2.uri)!
      const clientKeysStatic2 = generateX25519KeyPair()
      const clientEph3 = generateX25519KeyPair()
      const clientNonce3 = randomTokenBase64Url(16)
      const clientRepair = new TestRemoteClient(wsUrl)
      await clientRepair.connect()
      clientRepair.sendJson({
        type: 'pair_init',
        v: REMOTE_PROTOCOL_VERSION,
        pairId: decoded2.pairId,
        deviceName: 'iPhone 16 Pro',
        platform: 'ios',
        replaceDeviceId: authOk.deviceId,
        clientPubKey: clientKeysStatic2.publicKey,
        clientEphPubKey: clientEph3.publicKey,
        clientNonce: clientNonce3,
        proof: computePairInitProof({
          pairSecret: decoded2.pairSecret,
          hostId: decoded2.hostId,
          pairId: decoded2.pairId,
          clientPubKey: clientKeysStatic2.publicKey,
          clientEphPubKey: clientEph3.publicKey,
          clientNonce: clientNonce3
        })
      })
      const authOkRepair = await clientRepair.nextJson<RemoteAuthOkFrame>()
      expect(authOkRepair.type).toBe('auth_ok')
      const statusAfterRepair = await gateway.getStatus()
      expect(statusAfterRepair.devices.length).toBe(1)
      expect(statusAfterRepair.devices[0]!.deviceId).toBe(authOkRepair.deviceId)
      expect(statusAfterRepair.devices[0]!.deviceName).toBe('iPhone 16 Pro')
      client2.close()

      // 6. Revoking device immediately closes active connection & blocks reconnect
      await gateway.revokeDevice(authOkRepair.deviceId)
      const closeCode = await clientRepair.closed
      expect(closeCode).toBe(4003)

      const dhStatic2 = x25519SharedSecret(clientKeysStatic2.privateKey, decoded2.hostPubKey)
      const client3 = new TestRemoteClient(wsUrl)
      await client3.connect()
      client3.sendJson({
        type: 'auth_init',
        v: REMOTE_PROTOCOL_VERSION,
        deviceId: authOkRepair.deviceId,
        clientEphPubKey: clientEph3.publicKey,
        clientNonce: clientNonce3,
        proof: computeAuthInitProof({
          staticSharedSecret: dhStatic2,
          hostId: decoded2.hostId,
          deviceId: authOkRepair.deviceId,
          clientEphPubKey: clientEph3.publicKey,
          clientNonce: clientNonce3
        })
      })
      const revokedErr = await client3.nextJson<{ type: string; code: string }>()
      expect(revokedErr.type).toBe('auth_error')
      expect(revokedErr.code).toBe('DEVICE_REVOKED')
      client3.close()
    } finally {
      await gateway.shutdown()
    }
  })

  test('selectReachableRemoteEndpoints excludes proxy TUN and virtual adapters while keeping LAN and Tailscale', () => {
    const mk = (address: string, internal = false) => ({
      address,
      netmask: '255.255.255.0',
      family: 'IPv4' as const,
      mac: '00:00:00:00:00:00',
      internal,
      cidr: `${address}/24`
    })
    const endpoints = selectReachableRemoteEndpoints(
      {
        lo0: [mk('127.0.0.1', true)],
        utun3: [mk('198.19.0.1')], // Clash/Surge fake-IP TUN
        utun4: [mk('100.101.20.5')], // Tailscale CGNAT
        utun5: [mk('10.8.0.2')], // non-Tailscale VPN/virtual utun
        bridge100: [mk('192.168.64.1')], // VM bridge
        en0: [mk('192.168.1.42')], // Wi-Fi LAN
        en5: [mk('169.254.12.3')] // link-local
      },
      19421
    )
    expect(endpoints).toEqual([
      'ws://192.168.1.42:19421/v1/ws',
      'ws://100.101.20.5:19421/v1/ws'
    ])
  })

  test('store fails fast on corrupt JSON instead of overwriting trust ledger', async () => {
    const dir = makeTempDir()
    const remoteDir = join(dir, 'remote')
    const store = new RemoteStore(remoteDir)
    await store.ensureState()
    writeFileSync(join(remoteDir, 'devices.json'), '{broken-json', 'utf8')
    await expect(store.listDevices()).rejects.toThrow()
  })
})
