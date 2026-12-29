import Foundation

public enum RemoteProtocolConstants {
    public static let version = 1
    public static let pairingScheme = "pig"
    public static let pairingHost = "pair"
    public static let bonjourServiceType = "_pig-remote._tcp"
    public static let reactionEmojis: [String] = ["👍", "❤️", "😂", "🔥", "🎉", "🫡", "👀", "🤔"]
}

// MARK: - Pairing QR Payload

public struct RemotePairingPayload: Codable, Sendable, Equatable {
    public let v: Int
    public let hostId: String
    public let hostName: String
    public let hostPubKey: String
    public let endpoints: [String]
    public let relay: String?
    public let pairId: String
    public let pairSecret: String
    public let expiresAt: Int64

    public init(
        v: Int = RemoteProtocolConstants.version,
        hostId: String,
        hostName: String,
        hostPubKey: String,
        endpoints: [String],
        relay: String? = nil,
        pairId: String,
        pairSecret: String,
        expiresAt: Int64
    ) {
        self.v = v
        self.hostId = hostId
        self.hostName = hostName
        self.hostPubKey = hostPubKey
        self.endpoints = endpoints
        self.relay = relay
        self.pairId = pairId
        self.pairSecret = pairSecret
        self.expiresAt = expiresAt
    }

    public static func decode(uri: String) -> RemotePairingPayload? {
        let trimmed = uri.trimmingCharacters(in: .whitespacesAndNewlines)
        guard
            let components = URLComponents(string: trimmed),
            components.scheme?.lowercased() == RemoteProtocolConstants.pairingScheme,
            components.host?.lowercased() == RemoteProtocolConstants.pairingHost,
            let rawData = components.queryItems?.first(where: { $0.name == "d" })?.value,
            let decodedData = Base64URL.decode(rawData),
            let payload = try? JSONDecoder().decode(RemotePairingPayload.self, from: decodedData),
            payload.v == RemoteProtocolConstants.version,
            !payload.hostId.isEmpty,
            !payload.hostName.isEmpty,
            !payload.hostPubKey.isEmpty,
            !payload.pairId.isEmpty,
            !payload.pairSecret.isEmpty,
            (!payload.endpoints.isEmpty || (payload.relay?.isEmpty == false))
        else {
            return nil
        }
        return payload
    }
}

public enum Base64URL {
    public static func encode(_ data: Data) -> String {
        data.base64EncodedString()
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }

    public static func decode(_ string: String) -> Data? {
        var base64 = string
            .replacingOccurrences(of: "-", with: "+")
            .replacingOccurrences(of: "_", with: "/")
        let remainder = base64.count % 4
        if remainder > 0 {
            base64 += String(repeating: "=", count: 4 - remainder)
        }
        return Data(base64Encoded: base64)
    }
}

// MARK: - Paired Host Profile

public struct PairedHostProfile: Codable, Sendable, Equatable, Identifiable {
    public var id: String { hostId }
    public let hostId: String
    public var hostName: String
    public let hostPubKey: String
    public let deviceId: String
    public var endpoints: [String]
    public var relay: String?
    public let pairedAt: Date
    public var lastConnectedAt: Date?

    public init(
        hostId: String,
        hostName: String,
        hostPubKey: String,
        deviceId: String,
        endpoints: [String],
        relay: String? = nil,
        pairedAt: Date = Date(),
        lastConnectedAt: Date? = nil
    ) {
        self.hostId = hostId
        self.hostName = hostName
        self.hostPubKey = hostPubKey
        self.deviceId = deviceId
        self.endpoints = endpoints
        self.relay = relay
        self.pairedAt = pairedAt
        self.lastConnectedAt = lastConnectedAt
    }
}

// MARK: - Outer Wire Frames

public struct RemotePairInitFrame: Codable, Sendable {
    public let type: String
    public let v: Int
    public let pairId: String
    public let deviceName: String
    public let platform: String
    public let replaceDeviceId: String?
    public let clientPubKey: String
    public let clientEphPubKey: String
    public let clientNonce: String
    public let proof: String

    public init(
        pairId: String,
        deviceName: String,
        platform: String = "ios",
        replaceDeviceId: String? = nil,
        clientPubKey: String,
        clientEphPubKey: String,
        clientNonce: String,
        proof: String
    ) {
        self.type = "pair_init"
        self.v = RemoteProtocolConstants.version
        self.pairId = pairId
        self.deviceName = deviceName
        self.platform = platform
        self.replaceDeviceId = replaceDeviceId
        self.clientPubKey = clientPubKey
        self.clientEphPubKey = clientEphPubKey
        self.clientNonce = clientNonce
        self.proof = proof
    }
}

public struct RemoteAuthInitFrame: Codable, Sendable {
    public let type: String
    public let v: Int
    public let deviceId: String
    public let clientEphPubKey: String
    public let clientNonce: String
    public let proof: String

    public init(deviceId: String, clientEphPubKey: String, clientNonce: String, proof: String) {
        self.type = "auth_init"
        self.v = RemoteProtocolConstants.version
        self.deviceId = deviceId
        self.clientEphPubKey = clientEphPubKey
        self.clientNonce = clientNonce
        self.proof = proof
    }
}

public struct RemoteAuthOkFrame: Codable, Sendable {
    public let type: String
    public let v: Int
    public let hostId: String
    public let hostName: String
    public let deviceId: String
    public let hostEphPubKey: String
    public let hostNonce: String
    public let hostProof: String
    public let sessionToken: String
}

public struct RemoteAuthErrorFrame: Codable, Sendable {
    public let type: String
    public let code: String
    public let message: String
}

public struct RemoteEncryptedFrame: Codable, Sendable {
    public let type: String
    public let seq: Int
    public let ct: String

    public init(seq: Int, ct: String) {
        self.type = "enc"
        self.seq = seq
        self.ct = ct
    }
}

// MARK: - Projected Bot DTOs

public struct RemoteMediaRef: Codable, Sendable, Equatable, Identifiable {
    public let id: String
    public let mimeType: String
    public let name: String?
    public let size: Int?

    public init(id: String, mimeType: String, name: String? = nil, size: Int? = nil) {
        self.id = id
        self.mimeType = mimeType
        self.name = name
        self.size = size
    }
}

public struct RemoteBotAttachment: Codable, Sendable, Equatable {
    public let name: String
    public let exists: Bool
    public let size: Int?
    public let media: RemoteMediaRef?

    public init(name: String, exists: Bool, size: Int? = nil, media: RemoteMediaRef? = nil) {
        self.name = name
        self.exists = exists
        self.size = size
        self.media = media
    }
}

public struct RemoteReplyReference: Codable, Sendable, Equatable {
    public let id: String
    public let kind: String
    public let excerpt: String
    public let partial: Bool?

    public init(id: String, kind: String, excerpt: String, partial: Bool? = nil) {
        self.id = id
        self.kind = kind
        self.excerpt = excerpt
        self.partial = partial
    }
}

public struct RemoteMessageReaction: Codable, Sendable, Equatable {
    public let emoji: String
    public let actor: String
    public let createdAt: Int64

    public init(emoji: String, actor: String, createdAt: Int64) {
        self.emoji = emoji
        self.actor = actor
        self.createdAt = createdAt
    }
}

public struct RemoteBotUiCard: Codable, Sendable, Equatable {
    public let id: String
    public let title: String
    public let description: String?
    public let tone: String?
    public let hasHtml: Bool
    public let submitLabel: String?

    public init(
        id: String,
        title: String,
        description: String? = nil,
        tone: String? = nil,
        hasHtml: Bool = false,
        submitLabel: String? = nil
    ) {
        self.id = id
        self.title = title
        self.description = description
        self.tone = tone
        self.hasHtml = hasHtml
        self.submitLabel = submitLabel
    }
}

public struct RemoteBotTimelineItem: Codable, Sendable, Equatable, Identifiable {
    public let id: String
    public let kind: String
    // User fields
    public let text: String?
    public let images: [RemoteMediaRef]?
    public let replyTo: RemoteReplyReference?
    // Assistant fields
    public let messageType: String?
    public let content: String?
    public let taskIds: [String]?
    public let attachments: [RemoteBotAttachment]?
    // System fallback fields
    public let reason: String?
    public let retryable: Bool?
    // UI card fields
    public let card: RemoteBotUiCard?
    // Shared
    public var reactions: [RemoteMessageReaction]?
    public let createdAt: Int64

    public init(
        id: String,
        kind: String,
        text: String? = nil,
        images: [RemoteMediaRef]? = nil,
        replyTo: RemoteReplyReference? = nil,
        messageType: String? = nil,
        content: String? = nil,
        taskIds: [String]? = nil,
        attachments: [RemoteBotAttachment]? = nil,
        reason: String? = nil,
        retryable: Bool? = nil,
        card: RemoteBotUiCard? = nil,
        reactions: [RemoteMessageReaction]? = nil,
        createdAt: Int64
    ) {
        self.id = id
        self.kind = kind
        self.text = text
        self.images = images
        self.replyTo = replyTo
        self.messageType = messageType
        self.content = content
        self.taskIds = taskIds
        self.attachments = attachments
        self.reason = reason
        self.retryable = retryable
        self.card = card
        self.reactions = reactions
        self.createdAt = createdAt
    }

    public var displayText: String {
        switch kind {
        case "user", "system_fallback":
            return text ?? ""
        case "assistant":
            return content ?? ""
        case "ui_card":
            return card?.title ?? ""
        default:
            return text ?? content ?? ""
        }
    }
}

public struct RemoteBotFileChangeSummary: Codable, Sendable, Equatable {
    public let path: String
    public let status: String
    public let added: Int?
    public let removed: Int?

    public init(path: String, status: String, added: Int? = nil, removed: Int? = nil) {
        self.path = path
        self.status = status
        self.added = added
        self.removed = removed
    }
}

public struct RemoteBotTaskReceipt: Codable, Sendable, Equatable {
    public let summary: String
    public let changedFiles: [RemoteBotFileChangeSummary]
    public let totalAdded: Int
    public let totalRemoved: Int
    public let errorCode: String?
    public let errorMessage: String?
    public let collectedAt: Int64

    public init(
        summary: String,
        changedFiles: [RemoteBotFileChangeSummary],
        totalAdded: Int,
        totalRemoved: Int,
        errorCode: String? = nil,
        errorMessage: String? = nil,
        collectedAt: Int64
    ) {
        self.summary = summary
        self.changedFiles = changedFiles
        self.totalAdded = totalAdded
        self.totalRemoved = totalRemoved
        self.errorCode = errorCode
        self.errorMessage = errorMessage
        self.collectedAt = collectedAt
    }
}

public struct RemoteBotTask: Codable, Sendable, Equatable, Identifiable {
    public var id: String { taskId }
    public let taskId: String
    public let title: String
    public let summary: String
    public let projectName: String
    public let branch: String?
    public let mode: String
    public let executor: String
    public var status: String
    public let latestReceipt: RemoteBotTaskReceipt?
    public let createdAt: Int64
    public var updatedAt: Int64

    public var isActive: Bool {
        status == "starting" || status == "running" || status == "blocked_approval"
    }

    public init(
        taskId: String,
        title: String,
        summary: String,
        projectName: String,
        branch: String? = nil,
        mode: String,
        executor: String,
        status: String,
        latestReceipt: RemoteBotTaskReceipt? = nil,
        createdAt: Int64,
        updatedAt: Int64
    ) {
        self.taskId = taskId
        self.title = title
        self.summary = summary
        self.projectName = projectName
        self.branch = branch
        self.mode = mode
        self.executor = executor
        self.status = status
        self.latestReceipt = latestReceipt
        self.createdAt = createdAt
        self.updatedAt = updatedAt
    }
}

public struct RemoteTaskLiveProgress: Codable, Sendable, Equatable {
    public let taskId: String
    public let runId: String
    public let stage: String
    public let detail: String?
    public let updatedAt: Int64

    public init(taskId: String, runId: String, stage: String, detail: String? = nil, updatedAt: Int64) {
        self.taskId = taskId
        self.runId = runId
        self.stage = stage
        self.detail = detail
        self.updatedAt = updatedAt
    }
}

public struct RemoteApprovalOption: Codable, Sendable, Equatable, Identifiable {
    public let id: String
    public let label: String
    public let kind: String

    public var isAllow: Bool {
        kind == "allow_once" || kind == "allow_always"
    }

    public var isReject: Bool {
        kind == "reject_once" || kind == "reject_always"
    }

    public init(id: String, label: String, kind: String) {
        self.id = id
        self.label = label
        self.kind = kind
    }
}

public struct RemoteBotApproval: Codable, Sendable, Equatable, Identifiable {
    public var id: String { requestId }
    public let requestId: String
    public let sessionId: String
    public let source: String
    public let title: String
    public let summary: String
    public let detail: String?
    public let taskId: String?
    public let taskTitle: String?
    public let projectName: String?
    public let executor: String?
    public let options: [RemoteApprovalOption]
    public let allowReason: Bool?
    public let createdAt: Int64

    public init(
        requestId: String,
        sessionId: String,
        source: String,
        title: String,
        summary: String,
        detail: String? = nil,
        taskId: String? = nil,
        taskTitle: String? = nil,
        projectName: String? = nil,
        executor: String? = nil,
        options: [RemoteApprovalOption],
        allowReason: Bool? = nil,
        createdAt: Int64
    ) {
        self.requestId = requestId
        self.sessionId = sessionId
        self.source = source
        self.title = title
        self.summary = summary
        self.detail = detail
        self.taskId = taskId
        self.taskTitle = taskTitle
        self.projectName = projectName
        self.executor = executor
        self.options = options
        self.allowReason = allowReason
        self.createdAt = createdAt
    }
}

public struct RemoteModelOption: Codable, Sendable, Equatable, Identifiable {
    public var id: String { "\(provider)/\(modelId)" }
    public let provider: String
    public let providerName: String?
    public let modelId: String
    public let name: String
    public let reasoning: Bool
    public let thinkingLevels: [String]

    enum CodingKeys: String, CodingKey {
        case provider
        case providerName
        case modelId = "id"
        case name
        case reasoning
        case thinkingLevels
    }

    public init(
        provider: String,
        providerName: String? = nil,
        modelId: String,
        name: String,
        reasoning: Bool,
        thinkingLevels: [String]
    ) {
        self.provider = provider
        self.providerName = providerName
        self.modelId = modelId
        self.name = name
        self.reasoning = reasoning
        self.thinkingLevels = thinkingLevels
    }
}

public struct RemoteBotControls: Codable, Sendable, Equatable {
    public let provider: String?
    public let providerName: String?
    public let modelId: String?
    public let modelName: String?
    public let thinkingLevel: String
    public let thinkingLevels: [String]

    public init(
        provider: String? = nil,
        providerName: String? = nil,
        modelId: String? = nil,
        modelName: String? = nil,
        thinkingLevel: String,
        thinkingLevels: [String]
    ) {
        self.provider = provider
        self.providerName = providerName
        self.modelId = modelId
        self.modelName = modelName
        self.thinkingLevel = thinkingLevel
        self.thinkingLevels = thinkingLevels
    }
}

public struct RemoteBotStreamingReply: Codable, Sendable, Equatable {
    public let id: String
    public let messageType: String
    public let content: String
    public let taskIds: [String]?
    public let createdAt: Int64

    public init(id: String, messageType: String, content: String, taskIds: [String]? = nil, createdAt: Int64) {
        self.id = id
        self.messageType = messageType
        self.content = content
        self.taskIds = taskIds
        self.createdAt = createdAt
    }
}

public struct RemoteBotSnapshot: Codable, Sendable, Equatable {
    public let eventCursor: Int
    public let hostName: String
    public let avatar: String
    public let timeline: [RemoteBotTimelineItem]
    public let timelineStart: Int
    public let timelineTotal: Int
    public let tasks: [RemoteBotTask]
    public let taskProgress: [String: RemoteTaskLiveProgress]
    public let streaming: Bool
    public let activityPhase: String?
    public let reportingTaskIds: [String]
    public let streamingReply: RemoteBotStreamingReply?
    public let approvals: [RemoteBotApproval]
    public let controls: RemoteBotControls?

    public init(
        eventCursor: Int,
        hostName: String,
        avatar: String,
        timeline: [RemoteBotTimelineItem],
        timelineStart: Int,
        timelineTotal: Int,
        tasks: [RemoteBotTask],
        taskProgress: [String: RemoteTaskLiveProgress],
        streaming: Bool,
        activityPhase: String? = nil,
        reportingTaskIds: [String] = [],
        streamingReply: RemoteBotStreamingReply? = nil,
        approvals: [RemoteBotApproval] = [],
        controls: RemoteBotControls? = nil
    ) {
        self.eventCursor = eventCursor
        self.hostName = hostName
        self.avatar = avatar
        self.timeline = timeline
        self.timelineStart = timelineStart
        self.timelineTotal = timelineTotal
        self.tasks = tasks
        self.taskProgress = taskProgress
        self.streaming = streaming
        self.activityPhase = activityPhase
        self.reportingTaskIds = reportingTaskIds
        self.streamingReply = streamingReply
        self.approvals = approvals
        self.controls = controls
    }
}

public struct RemoteBotTimelinePage: Codable, Sendable, Equatable {
    public let items: [RemoteBotTimelineItem]
    public let start: Int
    public let total: Int
}

public struct RemoteListModelsResponse: Codable, Sendable, Equatable {
    public let models: [RemoteModelOption]
    public let scopedKeys: [String]?
    public let hasScope: Bool?
    public let current: RemoteBotControls?
}

public struct RemoteSendImageInput: Codable, Sendable, Equatable {
    public let mimeType: String
    public let data: String

    public init(mimeType: String, data: String) {
        self.mimeType = mimeType
        self.data = data
    }
}

// MARK: - Server Events

public enum RemoteBotEvent: Decodable, Sendable, Equatable {
    case timelineItem(RemoteBotTimelineItem)
    case timelineReplaced([RemoteBotTimelineItem])
    case reactionUpdated(messageId: String, reactions: [RemoteMessageReaction])
    case streamingChanged(streaming: Bool, activityPhase: String?, reportingTaskIds: [String])
    case activityChanged(activityPhase: String)
    case replyStream(RemoteBotStreamingReply?)
    case taskUpdated(RemoteBotTask)
    case taskProgressChanged(taskId: String, progress: RemoteTaskLiveProgress?)
    case tasksReplaced([RemoteBotTask])
    case approvalsChanged([RemoteBotApproval])
    case controlsChanged(RemoteBotControls?)
    case avatarChanged(String)
    case unknown

    enum CodingKeys: String, CodingKey {
        case type, item, timeline, messageId, reactions, streaming, activityPhase
        case reportingTaskIds, reply, task, taskId, progress, tasks, approvals, controls, avatar
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        let type = try c.decode(String.self, forKey: .type)
        switch type {
        case "timeline_item":
            self = .timelineItem(try c.decode(RemoteBotTimelineItem.self, forKey: .item))
        case "timeline_replaced":
            self = .timelineReplaced(try c.decode([RemoteBotTimelineItem].self, forKey: .timeline))
        case "reaction_updated":
            self = .reactionUpdated(
                messageId: try c.decode(String.self, forKey: .messageId),
                reactions: try c.decode([RemoteMessageReaction].self, forKey: .reactions)
            )
        case "streaming_changed":
            self = .streamingChanged(
                streaming: try c.decode(Bool.self, forKey: .streaming),
                activityPhase: try c.decodeIfPresent(String.self, forKey: .activityPhase),
                reportingTaskIds: try c.decodeIfPresent([String].self, forKey: .reportingTaskIds) ?? []
            )
        case "activity_changed":
            self = .activityChanged(activityPhase: try c.decode(String.self, forKey: .activityPhase))
        case "reply_stream":
            self = .replyStream(try c.decodeIfPresent(RemoteBotStreamingReply.self, forKey: .reply))
        case "task_updated":
            self = .taskUpdated(try c.decode(RemoteBotTask.self, forKey: .task))
        case "task_progress_changed":
            self = .taskProgressChanged(
                taskId: try c.decode(String.self, forKey: .taskId),
                progress: try c.decodeIfPresent(RemoteTaskLiveProgress.self, forKey: .progress)
            )
        case "tasks_replaced":
            self = .tasksReplaced(try c.decode([RemoteBotTask].self, forKey: .tasks))
        case "approvals_changed":
            self = .approvalsChanged(try c.decode([RemoteBotApproval].self, forKey: .approvals))
        case "controls_changed":
            self = .controlsChanged(try c.decodeIfPresent(RemoteBotControls.self, forKey: .controls))
        case "avatar_changed":
            self = .avatarChanged(try c.decode(String.self, forKey: .avatar))
        default:
            self = .unknown
        }
    }
}

public enum RemoteServerEvent: Decodable, Sendable, Equatable {
    case bot(RemoteBotEvent)
    case hostStatus(hostName: String, keepAwake: Bool)
    case unknown

    enum CodingKeys: String, CodingKey {
        case kind, event, hostName, keepAwake
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        let kind = try c.decode(String.self, forKey: .kind)
        switch kind {
        case "bot":
            self = .bot(try c.decode(RemoteBotEvent.self, forKey: .event))
        case "host_status":
            self = .hostStatus(
                hostName: try c.decode(String.self, forKey: .hostName),
                keepAwake: try c.decode(Bool.self, forKey: .keepAwake)
            )
        default:
            self = .unknown
        }
    }
}

public struct RemoteRpcErrorPayload: Codable, Sendable, Equatable, Error {
    public let code: String
    public let message: String

    public init(code: String, message: String) {
        self.code = code
        self.message = message
    }
}
