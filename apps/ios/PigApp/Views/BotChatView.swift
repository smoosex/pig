import PigProtocol
import PigStore
import SwiftUI

struct BotChatView: View {
    @Bindable var store: BotStore

    @State private var selectedTask: RemoteBotTask?
    @State private var showModelPicker = false
    @State private var showHostSettings = false
    @State private var showDirectScanner = false
    @FocusState private var composerFocused: Bool

    private let bottomAnchorId = "pig-bot-timeline-bottom"

    var body: some View {
        NavigationStack {
            VStack(spacing: 0) {
                if !store.activeTasks.isEmpty {
                    LiveTaskStripView(
                        tasks: store.activeTasks,
                        progressByTask: store.taskProgress,
                        onSelect: { selectedTask = $0 }
                    )
                    Divider()
                }

                connectionBanner

                ScrollViewReader { proxy in
                    ScrollView {
                        LazyVStack(spacing: 12) {
                            if store.hasOlderHistory {
                                Button {
                                    Task { await store.loadOlderTimeline() }
                                } label: {
                                    if store.loadingOlder {
                                        ProgressView().controlSize(.small)
                                    } else {
                                        Text(L10n.t("加载更早消息", "Load older messages"))
                                            .font(.caption)
                                    }
                                }
                                .buttonStyle(.bordered)
                                .controlSize(.small)
                                .padding(.top, 8)
                            }

                            if store.timeline.isEmpty && !store.streaming {
                                ContentUnavailableView(
                                    L10n.t("开始与 Pig Bot 对话", "Start chatting with Pig Bot"),
                                    systemImage: "sparkles",
                                    description: Text(L10n.t(
                                        "在这里派发代码任务、跟踪进展或审批本机权限请求。",
                                        "Delegate coding tasks, follow progress, and approve desktop permission prompts."
                                    ))
                                )
                                .padding(.top, 80)
                            }

                            ForEach(store.timeline) { item in
                                TimelineRowView(item: item, store: store, onSelectTask: { selectedTask = $0 })
                            }

                            if let stream = store.streamingReply {
                                HStack(alignment: .top) {
                                    MarkdownBlocksView(markdown: stream.content)
                                        .padding(.horizontal, 14)
                                        .padding(.vertical, 10)
                                        .background(Color(.secondarySystemGroupedBackground), in: RoundedRectangle(cornerRadius: 18, style: .continuous))
                                    Spacer(minLength: 28)
                                }
                            } else if store.streaming {
                                HStack(spacing: 8) {
                                    ProgressView().controlSize(.small)
                                    Text(streamingStatusText)
                                        .font(.caption)
                                        .foregroundStyle(.secondary)
                                    Spacer()
                                }
                                .padding(.horizontal, 6)
                            }

                            Color.clear
                                .frame(height: 8)
                                .id(bottomAnchorId)
                        }
                        .padding(.horizontal, 14)
                        .padding(.top, 12)
                        .frame(maxWidth: .infinity, minHeight: 1, alignment: .top)
                        .contentShape(Rectangle())
                        .onTapGesture {
                            if composerFocused {
                                composerFocused = false
                                dismissKeyboard()
                            }
                        }
                    }
                    .scrollDismissesKeyboard(.immediately)
                    .background(
                        Color.clear
                            .contentShape(Rectangle())
                            .onTapGesture {
                                if composerFocused {
                                    composerFocused = false
                                    dismissKeyboard()
                                }
                            }
                    )
                    .safeAreaInset(edge: .bottom, spacing: 0) {
                        if let firstApproval = store.approvals.first {
                            ApprovalCardView(
                                approval: firstApproval,
                                queueCount: store.approvals.count,
                                onReply: { choice, reason in
                                    await store.replyApproval(firstApproval, choice: choice, reason: reason)
                                }
                            )
                            .padding(.horizontal, 12)
                            .padding(.vertical, 8)
                            .transition(.move(edge: .bottom).combined(with: .opacity))
                        } else {
                            BotComposerView(store: store, isFocused: $composerFocused)
                        }
                    }
                    .onChange(of: store.timeline.count) { _, _ in
                        withAnimation(.easeOut(duration: 0.2)) {
                            proxy.scrollTo(bottomAnchorId, anchor: .bottom)
                        }
                    }
                    .onChange(of: store.streamingReply?.content) { _, _ in
                        proxy.scrollTo(bottomAnchorId, anchor: .bottom)
                    }
                    .onChange(of: composerFocused) { _, focused in
                        guard focused else { return }
                        Task {
                            try? await Task.sleep(for: .milliseconds(120))
                            withAnimation(.easeOut(duration: 0.2)) {
                                proxy.scrollTo(bottomAnchorId, anchor: .bottom)
                            }
                        }
                    }
                }
            }
            .background(Color(.systemGroupedBackground))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Button {
                        composerFocused = false
                        showHostSettings = true
                    } label: {
                        Image(systemName: "desktopcomputer")
                    }
                    .accessibilityLabel(L10n.t("主机与配对管理", "Hosts & Pairing"))
                }

                ToolbarItem(placement: .principal) {
                    Button {
                        composerFocused = false
                        showHostSettings = true
                    } label: {
                        HStack(spacing: 5) {
                            Circle()
                                .fill(statusDotColor)
                                .frame(width: 8, height: 8)
                            VStack(spacing: 0) {
                                HStack(spacing: 3) {
                                    Text(store.hostName)
                                        .font(.subheadline.weight(.semibold))
                                        .foregroundStyle(.primary)
                                        .lineLimit(1)
                                    Image(systemName: "chevron.down")
                                        .font(.system(size: 9, weight: .semibold))
                                        .foregroundStyle(.secondary)
                                }
                                Text(connectionSubtitle)
                                    .font(.caption2)
                                    .foregroundStyle(.secondary)
                            }
                        }
                    }
                    .buttonStyle(.plain)
                }

                ToolbarItem(placement: .topBarTrailing) {
                    Button {
                        composerFocused = false
                        showModelPicker = true
                    } label: {
                        Image(systemName: "slider.horizontal.3")
                    }
                    .accessibilityLabel(L10n.t("模型设置", "Model Settings"))
                }
            }
            .sheet(item: $selectedTask) { task in
                TaskDetailSheet(
                    task: task,
                    progress: store.taskProgress[task.taskId],
                    onStop: { await store.stopTask(task.taskId) }
                )
                .presentationDetents([.medium, .large])
            }
            .sheet(isPresented: $showModelPicker) {
                ModelPickerSheet(store: store)
                    .presentationDetents([.fraction(0.68), .large])
                    .presentationDragIndicator(.visible)
            }
            .sheet(isPresented: $showHostSettings) {
                HostSettingsSheet(store: store)
                    .presentationDetents([.medium, .large])
            }
            .sheet(isPresented: $showDirectScanner) {
                QRScannerView { scannedUri in
                    Task {
                        await store.pair(uri: scannedUri, deviceName: DeviceIdentity.displayName)
                    }
                }
            }
        }
    }

    @ViewBuilder
    private var connectionBanner: some View {
        switch store.phase {
        case .revoked:
            HStack(spacing: 10) {
                Image(systemName: "lock.slash.fill")
                    .foregroundStyle(.orange)
                Text(L10n.t(
                    "此设备已被电脑移除，需要重新扫码配对",
                    "This device was revoked on Pig Desktop. Scan a new QR code to reconnect."
                ))
                .font(.caption)
                .lineLimit(2)
                Spacer(minLength: 4)
                Button(L10n.t("重新扫码", "Scan QR")) {
                    composerFocused = false
                    showDirectScanner = true
                }
                .font(.caption.weight(.semibold))
                .buttonStyle(.borderedProminent)
                .controlSize(.small)
            }
            .padding(.horizontal, 14)
            .padding(.vertical, 9)
            .background(Color.orange.opacity(0.14))

        case let .error(message):
            HStack(spacing: 8) {
                Image(systemName: "wifi.exclamationmark")
                    .foregroundStyle(.orange)
                Text(message)
                    .font(.caption)
                    .lineLimit(2)
                Spacer(minLength: 4)
                if store.activeHost != nil {
                    Button(L10n.t("重连", "Retry")) {
                        Task { await store.reconnectActiveHost() }
                    }
                    .font(.caption.weight(.semibold))
                    .buttonStyle(.bordered)
                    .controlSize(.small)
                }
                Button {
                    composerFocused = false
                    showHostSettings = true
                } label: {
                    Image(systemName: "qrcode.viewfinder")
                }
                .buttonStyle(.bordered)
                .controlSize(.small)
                .accessibilityLabel(L10n.t("配对新设备", "Pair Device"))
            }
            .padding(.horizontal, 14)
            .padding(.vertical, 8)
            .background(Color.orange.opacity(0.12))

        case .connecting, .reconnecting, .pairing:
            HStack(spacing: 8) {
                ProgressView()
                    .controlSize(.mini)
                Text(connectionSubtitle)
                    .font(.caption)
                    .foregroundStyle(.secondary)
                Spacer()
            }
            .padding(.horizontal, 14)
            .padding(.vertical, 7)
            .background(Color(.secondarySystemBackground))

        default:
            EmptyView()
        }
    }

    private var statusDotColor: Color {
        switch store.phase {
        case .connected: return .green
        case .demo: return .orange
        case .connecting, .reconnecting, .pairing: return .yellow
        case .revoked, .error, .idle: return .red
        }
    }

    private var connectionSubtitle: String {
        switch store.phase {
        case .connected:
            return store.controls?.modelName ?? L10n.t("已加密连接", "Encrypted")
        case .demo:
            return L10n.t("离线演示模式", "Demo Mode")
        case .connecting:
            return L10n.t("正在连接…", "Connecting…")
        case .reconnecting:
            return L10n.t("正在重连…", "Reconnecting…")
        case .pairing:
            return L10n.t("正在配对…", "Pairing…")
        case .revoked:
            return L10n.t("需要重新配对", "Pairing Required")
        default:
            return L10n.t("未连接", "Disconnected")
        }
    }

    private var streamingStatusText: String {
        switch store.activityPhase {
        case "tool_delegate": return L10n.t("正在调度后台任务…", "Delegating task…")
        case "tool_read": return L10n.t("正在查阅上下文…", "Reading context…")
        case "tool_web": return L10n.t("正在检索网页…", "Searching web…")
        case "tool_memory": return L10n.t("正在检索记忆…", "Checking memory…")
        default: return L10n.t("Bot 正在思考…", "Bot is thinking…")
        }
    }
}
