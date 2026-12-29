import Foundation
import Observation
import PigProtocol
import PigTransport

public enum ConnectionPhase: Sendable, Equatable {
    case idle
    case pairing
    case connecting
    case connected
    case reconnecting
    case demo
    case revoked(String)
    case error(String)

    public var isConnectedOrDemo: Bool {
        self == .connected || self == .demo
    }

    public var isBusyConnecting: Bool {
        self == .pairing || self == .connecting || self == .reconnecting
    }

    public var isRevoked: Bool {
        if case .revoked = self { return true }
        return false
    }
}

private struct EmptyOkResponse: Decodable, Sendable {
    let ok: Bool?
}

private struct SendMessageRpcParams: Encodable {
    let text: String
    let images: [RemoteSendImageInput]?
    let replyTo: RemoteReplyReference?
}

private struct SendMessageRpcResponse: Decodable, Sendable {
    let item: RemoteBotTimelineItem
}

private struct TimelinePageRpcParams: Encodable {
    let before: Int
    let limit: Int
}

private struct ToggleReactionRpcParams: Encodable {
    let messageId: String
    let emoji: String
}

private struct ToggleReactionRpcResponse: Decodable, Sendable {
    let reactions: [RemoteMessageReaction]
}

private struct StopTaskRpcParams: Encodable {
    let taskId: String
}

private struct StopTaskRpcResponse: Decodable, Sendable {
    let task: RemoteBotTask?
}

private struct ReplyApprovalRpcParams: Encodable {
    let requestId: String
    let sessionId: String
    let source: String
    let choice: String?
    let reason: String?
}

private struct ReplyApprovalRpcResponse: Decodable, Sendable {
    let resolved: Bool
}

private struct SetModelRpcParams: Encodable {
    let provider: String
    let id: String
}

private struct SetThinkingRpcParams: Encodable {
    let level: String
}

private struct ControlsRpcResponse: Decodable, Sendable {
    let controls: RemoteBotControls?
}

/// Single source of truth for the iOS Bot Theater, host pairing, reconnection, and offline Demo mode.
@Observable
@MainActor
public final class BotStore {
    public private(set) var hosts: [PairedHostProfile] = []
    public private(set) var activeHost: PairedHostProfile?
    public private(set) var phase: ConnectionPhase = .idle
    public private(set) var isDemoMode = false
    public private(set) var lastError: String?
    public private(set) var discoveredLanHosts: [DiscoveredLanHost] = []

    // Bot theater state
    public private(set) var hostName: String = "Pig Desktop"
    public private(set) var avatar: String = "clover"
    public private(set) var timeline: [RemoteBotTimelineItem] = []
    public private(set) var timelineStart: Int = 0
    public private(set) var timelineTotal: Int = 0
    public private(set) var loadingOlder = false
    public private(set) var tasks: [RemoteBotTask] = []
    public private(set) var taskProgress: [String: RemoteTaskLiveProgress] = [:]
    public private(set) var streaming = false
    public private(set) var activityPhase: String?
    public private(set) var reportingTaskIds: [String] = []
    public private(set) var streamingReply: RemoteBotStreamingReply?
    public private(set) var approvals: [RemoteBotApproval] = []
    public private(set) var controls: RemoteBotControls?
    public private(set) var availableModels: [RemoteModelOption] = []
    public private(set) var scopedModelKeys: [String] = []
    public private(set) var hasModelScope = false
    public private(set) var mediaCache: [String: Data] = [:]

    public var replyTarget: RemoteBotTimelineItem?

    private let hostStore: KeychainHostStore
    private let client: RemoteClient
    private var eventLoopTask: Task<Void, Never>?
    private var reconnectTask: Task<Void, Never>?
    private var lanBrowser: BonjourHostBrowser?
    private var inFlightMedia: Set<String> = []
    private var reconnectAttempt = 0
    private var autoReconnectEnabled = false

    public var activeTasks: [RemoteBotTask] {
        tasks
            .filter(\.isActive)
            .sorted { lhs, rhs in
                let rank: (String) -> Int = { $0 == "blocked_approval" ? 0 : ($0 == "running" ? 1 : 2) }
                if rank(lhs.status) != rank(rhs.status) {
                    return rank(lhs.status) < rank(rhs.status)
                }
                return lhs.updatedAt > rhs.updatedAt
            }
    }

    public var hasOlderHistory: Bool {
        timelineStart > 0
    }

    public init(hostStore: KeychainHostStore = KeychainHostStore(), client: RemoteClient = RemoteClient()) {
        self.hostStore = hostStore
        self.client = client
        self.hosts = hostStore.listHosts()
        if let activeId = hostStore.activeHostId() {
            self.activeHost = hosts.first(where: { $0.hostId == activeId })
        }
    }

    // MARK: - Lifecycle & Discovery

    public func bootstrap() async {
        startEventStreamIfNeeded()
        if let host = activeHost {
            await connect(to: host)
        }
    }

    public func startLanDiscovery() {
        guard lanBrowser == nil else { return }
        let browser = BonjourHostBrowser { [weak self] found in
            Task { @MainActor [weak self] in
                self?.discoveredLanHosts = found
            }
        }
        lanBrowser = browser
        browser.start()
    }

    public func stopLanDiscovery() {
        lanBrowser?.stop()
        lanBrowser = nil
    }

    public func handleSceneDidBecomeActive() async {
        guard !isDemoMode, let host = activeHost else { return }
        if phase.isRevoked { return }
        if phase != .connected && !phase.isBusyConnecting {
            await connect(to: host)
        } else if phase == .connected {
            await refreshSnapshot()
        }
    }

    public func handleSceneDidEnterBackground() {
        reconnectTask?.cancel()
        reconnectTask = nil
    }

    // MARK: - Pairing, Connecting & Demo Mode

    public func pair(uri: String, deviceName: String) async {
        guard let payload = RemotePairingPayload.decode(uri: uri) else {
            lastError = "Invalid Pig pairing QR code."
            phase = .error(lastError!)
            return
        }
        let nowMs = Int64(Date().timeIntervalSince1970 * 1000)
        if nowMs > payload.expiresAt {
            lastError = "Pairing QR code has expired. Refresh the code on Pig Desktop."
            phase = .error(lastError!)
            return
        }

        isDemoMode = false
        lastError = nil
        phase = .pairing
        autoReconnectEnabled = false
        reconnectTask?.cancel()
        startEventStreamIfNeeded()

        let existingDeviceId = hosts.first(where: { $0.hostId == payload.hostId })?.deviceId
        do {
            let (profile, privKey) = try await client.pair(
                payload: payload,
                deviceName: deviceName,
                replaceDeviceId: existingDeviceId
            )
            try hostStore.saveHost(profile, clientPrivateKey: privKey)
            hosts = hostStore.listHosts()
            activeHost = profile
            hostName = profile.hostName
            autoReconnectEnabled = true
            reconnectAttempt = 0
            phase = .connected
            await refreshSnapshot()
            await refreshModels()
        } catch {
            lastError = error.localizedDescription
            phase = .error(error.localizedDescription)
        }
    }

    public func connect(to profile: PairedHostProfile) async {
        guard let privKey = hostStore.loadPrivateKey(forHostId: profile.hostId) else {
            lastError = "Missing device credentials in Keychain. Please scan a new QR code."
            phase = .error(lastError!)
            return
        }

        isDemoMode = false
        lastError = nil
        activeHost = profile
        hostStore.setActiveHostId(profile.hostId)
        hostName = profile.hostName
        phase = reconnectAttempt > 0 ? .reconnecting : .connecting
        autoReconnectEnabled = true
        reconnectTask?.cancel()
        startEventStreamIfNeeded()

        do {
            let authOk = try await client.connect(profile: profile, clientPrivateKey: privKey)
            var updated = profile
            updated.hostName = authOk.hostName
            updated.lastConnectedAt = Date()
            try? hostStore.saveHost(updated)
            hosts = hostStore.listHosts()
            activeHost = updated
            hostName = authOk.hostName
            reconnectAttempt = 0
            phase = .connected
            await refreshSnapshot()
            await refreshModels()
        } catch let err as RemoteClientError {
            if case let .authRejected(code, message) = err, code == "DEVICE_REVOKED" || code == "DEVICE_UNKNOWN" {
                autoReconnectEnabled = false
                lastError = message
                phase = .revoked(message)
                return
            }
            lastError = err.localizedDescription
            phase = .error(err.localizedDescription)
            scheduleReconnect()
        } catch {
            lastError = error.localizedDescription
            phase = .error(error.localizedDescription)
            scheduleReconnect()
        }
    }

    public func reconnectActiveHost() async {
        guard !isDemoMode, let host = activeHost else { return }
        reconnectAttempt = 0
        await connect(to: host)
    }

    public func enterDemoMode() {
        autoReconnectEnabled = false
        reconnectTask?.cancel()
        Task { await client.disconnect() }
        isDemoMode = true
        lastError = nil
        phase = .demo
        applySnapshot(DemoFixtures.initialSnapshot())
        availableModels = DemoFixtures.demoModels()
        scopedModelKeys = [DemoFixtures.demoModels().first?.id].compactMap { $0 }
        hasModelScope = true
    }

    public func exitDemoMode() {
        isDemoMode = false
        clearBotState()
        phase = .idle
        if let host = activeHost {
            Task { await connect(to: host) }
        }
    }

    public func unpairHost(_ hostId: String) {
        if activeHost?.hostId == hostId {
            autoReconnectEnabled = false
            reconnectTask?.cancel()
            Task { await client.disconnect() }
            clearBotState()
            phase = .idle
        }
        hostStore.removeHost(hostId: hostId)
        hosts = hostStore.listHosts()
        if let nextId = hostStore.activeHostId() {
            activeHost = hosts.first(where: { $0.hostId == nextId })
        } else {
            activeHost = nil
        }
    }

    // MARK: - Bot Actions

    public func refreshSnapshot() async {
        guard !isDemoMode else { return }
        do {
            let snapshot: RemoteBotSnapshot = try await client.call(method: "bot.getSnapshot")
            applySnapshot(snapshot)
        } catch {
            lastError = error.localizedDescription
        }
    }

    public func loadOlderTimeline() async {
        guard !loadingOlder, hasOlderHistory, !isDemoMode else { return }
        loadingOlder = true
        defer { loadingOlder = false }
        do {
            let page: RemoteBotTimelinePage = try await client.call(
                method: "bot.getTimelinePage",
                params: TimelinePageRpcParams(before: timelineStart, limit: 60)
            )
            let existingIds = Set(timeline.map(\.id))
            let prepended = page.items.filter { !existingIds.contains($0.id) }
            timeline = prepended + timeline
            timelineStart = page.start
            timelineTotal = page.total
        } catch {
            lastError = error.localizedDescription
        }
    }

    public func sendMessage(text: String, images: [RemoteSendImageInput] = []) async {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty || !images.isEmpty else { return }

        let replyRef: RemoteReplyReference? = replyTarget.map { target in
            RemoteReplyReference(
                id: target.id,
                kind: target.kind == "user" ? "user" : "assistant",
                excerpt: String(target.displayText.prefix(240))
            )
        }
        replyTarget = nil

        if isDemoMode {
            await handleDemoSend(text: trimmed, replyTo: replyRef)
            return
        }

        do {
            let res: SendMessageRpcResponse = try await client.call(
                method: "bot.sendMessage",
                params: SendMessageRpcParams(
                    text: trimmed,
                    images: images.isEmpty ? nil : images,
                    replyTo: replyRef
                )
            )
            appendOrReplaceTimelineItem(res.item)
        } catch {
            lastError = error.localizedDescription
        }
    }

    public func toggleReaction(messageId: String, emoji: String) async {
        if isDemoMode {
            guard let idx = timeline.firstIndex(where: { $0.id == messageId }) else { return }
            var current = timeline[idx].reactions ?? []
            if let existing = current.firstIndex(where: { $0.actor == "user" && $0.emoji == emoji }) {
                current.remove(at: existing)
            } else {
                current.append(RemoteMessageReaction(emoji: emoji, actor: "user", createdAt: Int64(Date().timeIntervalSince1970 * 1000)))
            }
            timeline[idx].reactions = current
            return
        }
        do {
            let res: ToggleReactionRpcResponse = try await client.call(
                method: "bot.toggleReaction",
                params: ToggleReactionRpcParams(messageId: messageId, emoji: emoji)
            )
            if let idx = timeline.firstIndex(where: { $0.id == messageId }) {
                timeline[idx].reactions = res.reactions
            }
        } catch {
            lastError = error.localizedDescription
        }
    }

    public func abortTurn() async {
        if isDemoMode {
            streaming = false
            streamingReply = nil
            return
        }
        do {
            let _: EmptyOkResponse = try await client.call(method: "bot.abort")
        } catch {
            lastError = error.localizedDescription
        }
    }

    public func retryLastMessage() async {
        guard !isDemoMode else { return }
        do {
            let _: EmptyOkResponse = try await client.call(method: "bot.retryLast")
        } catch {
            lastError = error.localizedDescription
        }
    }

    public func stopTask(_ taskId: String) async {
        if isDemoMode {
            if let idx = tasks.firstIndex(where: { $0.taskId == taskId }) {
                tasks[idx].status = "stopped"
                tasks[idx].updatedAt = Int64(Date().timeIntervalSince1970 * 1000)
            }
            approvals.removeAll { $0.taskId == taskId }
            taskProgress.removeValue(forKey: taskId)
            return
        }
        do {
            let res: StopTaskRpcResponse = try await client.call(
                method: "bot.stopTask",
                params: StopTaskRpcParams(taskId: taskId)
            )
            if let updated = res.task {
                upsertTask(updated)
            }
        } catch {
            lastError = error.localizedDescription
        }
    }

    public func replyApproval(_ approval: RemoteBotApproval, choice: String?, reason: String? = nil) async {
        if isDemoMode {
            approvals.removeAll { $0.requestId == approval.requestId }
            if let taskId = approval.taskId, let idx = tasks.firstIndex(where: { $0.taskId == taskId }) {
                let approved = approval.options.first(where: { $0.id == choice })?.isAllow ?? false
                tasks[idx].status = approved ? "completed" : "stopped"
                tasks[idx].updatedAt = Int64(Date().timeIntervalSince1970 * 1000)
                taskProgress.removeValue(forKey: taskId)
                let replyText = approved
                    ? "已批准执行权限，测试验证已完成：`typecheck` 与 `remote-gateway.test.ts` 全部通过。"
                    : "已拒绝该命令执行，后台任务已停止并保留 worktree 现场。"
                appendOrReplaceTimelineItem(RemoteBotTimelineItem(
                    id: "demo-reply-\(UUID().uuidString.prefix(8))",
                    kind: "assistant",
                    messageType: "delivery",
                    content: replyText,
                    taskIds: [taskId],
                    createdAt: Int64(Date().timeIntervalSince1970 * 1000)
                ))
            }
            return
        }
        do {
            let _: ReplyApprovalRpcResponse = try await client.call(
                method: "bot.replyApproval",
                params: ReplyApprovalRpcParams(
                    requestId: approval.requestId,
                    sessionId: approval.sessionId,
                    source: approval.source,
                    choice: choice,
                    reason: reason
                )
            )
            approvals.removeAll { $0.requestId == approval.requestId }
        } catch {
            lastError = error.localizedDescription
        }
    }

    public func refreshModels() async {
        guard !isDemoMode else {
            availableModels = DemoFixtures.demoModels()
            scopedModelKeys = [DemoFixtures.demoModels().first?.id].compactMap { $0 }
            hasModelScope = true
            return
        }
        do {
            let res: RemoteListModelsResponse = try await client.call(method: "bot.listModels")
            availableModels = res.models
            scopedModelKeys = res.scopedKeys ?? []
            hasModelScope = res.hasScope ?? false
            if let current = res.current {
                controls = current
            }
        } catch {
            // Non-fatal: model list can be retried when picker opens.
        }
    }

    public func setModel(provider: String, modelId: String) async {
        if isDemoMode {
            if let model = availableModels.first(where: { $0.provider == provider && $0.modelId == modelId }) {
                controls = RemoteBotControls(
                    provider: model.provider,
                    providerName: model.providerName,
                    modelId: model.modelId,
                    modelName: model.name,
                    thinkingLevel: controls?.thinkingLevel ?? "medium",
                    thinkingLevels: model.thinkingLevels
                )
            }
            return
        }
        do {
            let res: ControlsRpcResponse = try await client.call(
                method: "bot.setModel",
                params: SetModelRpcParams(provider: provider, id: modelId)
            )
            controls = res.controls
        } catch {
            lastError = error.localizedDescription
        }
    }

    public func setThinking(level: String) async {
        let previous = controls
        if let cur = controls {
            controls = RemoteBotControls(
                provider: cur.provider,
                providerName: cur.providerName,
                modelId: cur.modelId,
                modelName: cur.modelName,
                thinkingLevel: level,
                thinkingLevels: cur.thinkingLevels
            )
        }
        if isDemoMode { return }
        do {
            let res: ControlsRpcResponse = try await client.call(
                method: "bot.setThinking",
                params: SetThinkingRpcParams(level: level)
            )
            controls = res.controls
        } catch {
            controls = previous
            lastError = error.localizedDescription
        }
    }

    public func loadMediaIfNeeded(mediaId: String) async {
        guard !isDemoMode, mediaCache[mediaId] == nil, !inFlightMedia.contains(mediaId) else { return }
        inFlightMedia.insert(mediaId)
        defer { inFlightMedia.remove(mediaId) }
        do {
            let bytes = try await client.fetchMedia(mediaId: mediaId)
            if mediaCache.count > 120 {
                mediaCache.removeAll()
            }
            mediaCache[mediaId] = bytes
        } catch {
            // Image remains retryable on next appearance.
        }
    }

    // MARK: - Event Application

    public func applySnapshot(_ snapshot: RemoteBotSnapshot) {
        hostName = snapshot.hostName
        avatar = snapshot.avatar
        timeline = snapshot.timeline
        timelineStart = snapshot.timelineStart
        timelineTotal = snapshot.timelineTotal
        tasks = snapshot.tasks
        taskProgress = snapshot.taskProgress
        streaming = snapshot.streaming
        activityPhase = snapshot.activityPhase
        reportingTaskIds = snapshot.reportingTaskIds
        streamingReply = snapshot.streamingReply
        approvals = snapshot.approvals
        controls = snapshot.controls
    }

    public func applyBotEvent(_ event: RemoteBotEvent) {
        switch event {
        case let .timelineItem(item):
            appendOrReplaceTimelineItem(item)
            if let stream = streamingReply, stream.id == item.id {
                streamingReply = nil
            }
        case let .timelineReplaced(items):
            timeline = items
            timelineStart = 0
            timelineTotal = items.count
        case let .reactionUpdated(messageId, reactions):
            if let idx = timeline.firstIndex(where: { $0.id == messageId }) {
                timeline[idx].reactions = reactions
            }
        case let .streamingChanged(isStreaming, phase, reporting):
            streaming = isStreaming
            activityPhase = phase
            reportingTaskIds = reporting
            if !isStreaming {
                streamingReply = nil
            }
        case let .activityChanged(phase):
            activityPhase = phase
        case let .replyStream(reply):
            streamingReply = reply
        case let .taskUpdated(task):
            upsertTask(task)
        case let .taskProgressChanged(taskId, progress):
            if let progress {
                taskProgress[taskId] = progress
            } else {
                taskProgress.removeValue(forKey: taskId)
            }
        case let .tasksReplaced(nextTasks):
            tasks = nextTasks
        case let .approvalsChanged(nextApprovals):
            approvals = nextApprovals
        case let .controlsChanged(nextControls):
            controls = nextControls
        case let .avatarChanged(nextAvatar):
            avatar = nextAvatar
        case .unknown:
            break
        }
    }

    // MARK: - Internal Helpers

    private func startEventStreamIfNeeded() {
        guard eventLoopTask == nil else { return }
        eventLoopTask = Task { [weak self] in
            guard let self else { return }
            let stream = await client.makeEventStream()
            for await event in stream {
                if Task.isCancelled { break }
                switch event {
                case let .connected(name, _):
                    self.hostName = name
                    self.phase = .connected
                    self.lastError = nil
                case let .serverEvent(serverEvent):
                    switch serverEvent {
                    case let .bot(botEvent):
                        self.applyBotEvent(botEvent)
                    case let .hostStatus(name, _):
                        self.hostName = name
                    case .unknown:
                        break
                    }
                case let .disconnected(error, revoked):
                    if revoked {
                        self.autoReconnectEnabled = false
                    }
                    if !self.isDemoMode {
                        self.lastError = error
                        self.phase = revoked ? .revoked(error ?? "Device revoked") : .reconnecting
                        if self.autoReconnectEnabled {
                            self.scheduleReconnect()
                        }
                    }
                }
            }
        }
    }

    private func scheduleReconnect() {
        guard autoReconnectEnabled, !isDemoMode, let host = activeHost else { return }
        reconnectTask?.cancel()
        reconnectAttempt = min(reconnectAttempt + 1, 6)
        let delaySeconds = min(pow(2.0, Double(reconnectAttempt - 1)), 20.0)
        reconnectTask = Task { [weak self] in
            try? await Task.sleep(for: .seconds(delaySeconds))
            guard !Task.isCancelled, let self, self.autoReconnectEnabled, !self.isDemoMode else { return }
            await self.connect(to: host)
        }
    }

    private func appendOrReplaceTimelineItem(_ item: RemoteBotTimelineItem) {
        if let idx = timeline.firstIndex(where: { $0.id == item.id }) {
            timeline[idx] = item
        } else {
            timeline.append(item)
            timelineTotal += 1
        }
    }

    private func upsertTask(_ task: RemoteBotTask) {
        if let idx = tasks.firstIndex(where: { $0.taskId == task.taskId }) {
            tasks[idx] = task
        } else {
            tasks.insert(task, at: 0)
        }
    }

    private func clearBotState() {
        timeline = []
        timelineStart = 0
        timelineTotal = 0
        tasks = []
        taskProgress = [:]
        streaming = false
        activityPhase = nil
        reportingTaskIds = []
        streamingReply = nil
        approvals = []
        controls = nil
        replyTarget = nil
        mediaCache = [:]
    }

    private func handleDemoSend(text: String, replyTo: RemoteReplyReference?) async {
        let now = Int64(Date().timeIntervalSince1970 * 1000)
        appendOrReplaceTimelineItem(RemoteBotTimelineItem(
            id: "demo-user-\(UUID().uuidString.prefix(8))",
            kind: "user",
            text: text,
            replyTo: replyTo,
            createdAt: now
        ))
        streaming = true
        activityPhase = "thinking"
        let replyId = "demo-bot-\(UUID().uuidString.prefix(8))"
        let fullText = "收到！这是 **Pig iOS 演示模式** 的离线回复。\n\n扫描电脑端「设置 → 移动设备」的二维码后，即可通过端到端加密通道直接控制本机 Pig Bot、查看实时任务进度并审批权限。"
        try? await Task.sleep(for: .milliseconds(350))
        streamingReply = RemoteBotStreamingReply(
            id: replyId,
            messageType: "text",
            content: String(fullText.prefix(24)),
            createdAt: now + 350
        )
        try? await Task.sleep(for: .milliseconds(350))
        streaming = false
        streamingReply = nil
        appendOrReplaceTimelineItem(RemoteBotTimelineItem(
            id: replyId,
            kind: "assistant",
            messageType: "text",
            content: fullText,
            createdAt: now + 700
        ))
    }
}
