import PigProtocol
import PigStore
import SwiftUI

struct LiveTaskStripView: View {
    let tasks: [RemoteBotTask]
    let progressByTask: [String: RemoteTaskLiveProgress]
    let onSelect: (RemoteBotTask) -> Void

    var body: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                ForEach(tasks.prefix(4)) { task in
                    Button {
                        onSelect(task)
                    } label: {
                        HStack(spacing: 6) {
                            statusIndicator(task.status)
                            VStack(alignment: .leading, spacing: 1) {
                                Text(task.title)
                                    .font(.caption.weight(.medium))
                                    .lineLimit(1)
                                Text(subtitle(for: task))
                                    .font(.caption2)
                                    .foregroundStyle(.secondary)
                                    .lineLimit(1)
                            }
                        }
                        .padding(.horizontal, 10)
                        .padding(.vertical, 7)
                        .background(Color(.secondarySystemBackground), in: RoundedRectangle(cornerRadius: 12))
                        .overlay(
                            RoundedRectangle(cornerRadius: 12)
                                .stroke(task.status == "blocked_approval" ? Color.orange.opacity(0.6) : Color(.separator).opacity(0.4), lineWidth: 0.8)
                        )
                    }
                    .buttonStyle(.plain)
                }
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 8)
        }
        .background(.bar)
    }

    @ViewBuilder
    private func statusIndicator(_ status: String) -> some View {
        if status == "blocked_approval" {
            Image(systemName: "exclamationmark.circle.fill")
                .font(.caption)
                .foregroundStyle(.orange)
        } else {
            ProgressView()
                .controlSize(.mini)
        }
    }

    private func subtitle(for task: RemoteBotTask) -> String {
        if task.status == "blocked_approval" {
            return "\(task.projectName) · \(L10n.t("等待审批", "Approval needed"))"
        }
        if let progress = progressByTask[task.taskId] {
            let stageText = stageLabel(progress.stage)
            if let detail = progress.detail, !detail.isEmpty {
                return "\(stageText) · \(detail)"
            }
            return "\(task.projectName) · \(stageText)"
        }
        return "\(task.projectName) · \(task.executor)"
    }

    private func stageLabel(_ stage: String) -> String {
        switch stage {
        case "reading": return L10n.t("读取文件", "Reading")
        case "searching": return L10n.t("搜索代码", "Searching")
        case "editing": return L10n.t("修改代码", "Editing")
        case "running_command": return L10n.t("执行命令", "Running")
        case "testing": return L10n.t("运行测试", "Testing")
        case "building": return L10n.t("构建检查", "Building")
        case "browsing": return L10n.t("浏览网页", "Browsing")
        case "subagent": return L10n.t("子任务", "Subagent")
        default: return L10n.t("思考中", "Thinking")
        }
    }
}

struct TaskDetailSheet: View {
    let task: RemoteBotTask
    let progress: RemoteTaskLiveProgress?
    let onStop: () async -> Void

    @Environment(\.dismiss) private var dismiss
    @State private var stopping = false

    var body: some View {
        NavigationStack {
            List {
                Section(L10n.t("任务状态", "Task Status")) {
                    LabeledContent(L10n.t("状态", "Status"), value: task.status)
                    LabeledContent(L10n.t("项目", "Project"), value: task.projectName)
                    if let branch = task.branch {
                        LabeledContent(L10n.t("分支", "Branch"), value: branch)
                    }
                    LabeledContent(L10n.t("执行器", "Executor"), value: task.executor)
                    LabeledContent(L10n.t("模式", "Mode"), value: task.mode)
                    if let progress {
                        LabeledContent(
                            L10n.t("当前阶段", "Live Stage"),
                            value: [progress.stage, progress.detail].compactMap { $0 }.joined(separator: " · ")
                        )
                    }
                }

                if !task.summary.isEmpty {
                    Section(L10n.t("摘要", "Summary")) {
                        Text(task.summary)
                            .font(.subheadline)
                    }
                }

                if let receipt = task.latestReceipt {
                    Section(L10n.t("执行回执", "Receipt")) {
                        if !receipt.summary.isEmpty {
                            Text(receipt.summary)
                                .font(.subheadline)
                        }
                        if !receipt.changedFiles.isEmpty {
                            LabeledContent(
                                L10n.t("代码变更", "Diff"),
                                value: "\(receipt.changedFiles.count) files (+\(receipt.totalAdded) / -\(receipt.totalRemoved))"
                            )
                            ForEach(receipt.changedFiles, id: \.path) { file in
                                HStack {
                                    Text(file.path)
                                        .font(.caption.monospaced())
                                        .lineLimit(1)
                                        .truncationMode(.middle)
                                    Spacer()
                                    if let added = file.added, let removed = file.removed {
                                        Text("+\(added) -\(removed)")
                                            .font(.caption2.monospaced())
                                            .foregroundStyle(.secondary)
                                    }
                                }
                            }
                        }
                        if let errMsg = receipt.errorMessage, !errMsg.isEmpty {
                            Text(errMsg)
                                .font(.caption)
                                .foregroundStyle(.red)
                        }
                    }
                }

                if task.isActive {
                    Section {
                        Button(role: .destructive) {
                            stopping = true
                            Task {
                                await onStop()
                                stopping = false
                                dismiss()
                            }
                        } label: {
                            HStack {
                                Spacer()
                                if stopping {
                                    ProgressView()
                                } else {
                                    Label(L10n.t("停止任务", "Stop Task"), systemImage: "stop.circle.fill")
                                }
                                Spacer()
                            }
                        }
                        .disabled(stopping)
                    }
                }
            }
            .navigationTitle(task.title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button(L10n.t("完成", "Done")) { dismiss() }
                }
            }
        }
    }
}
