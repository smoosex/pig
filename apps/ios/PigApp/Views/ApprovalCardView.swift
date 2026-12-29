import PigProtocol
import SwiftUI
import UIKit

struct ApprovalCardView: View {
    let approval: RemoteBotApproval
    let queueCount: Int
    let onReply: (String?, String?) async -> Void

    @State private var submitting = false
    @State private var showReasonField = false
    @State private var denyReason = ""

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(spacing: 8) {
                Image(systemName: "exclamationmark.shield.fill")
                    .foregroundStyle(.orange)
                VStack(alignment: .leading, spacing: 2) {
                    Text(approval.title)
                        .font(.subheadline.weight(.semibold))
                    if let project = approval.projectName, let taskTitle = approval.taskTitle {
                        Text("\(project) · \(taskTitle)")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                            .lineLimit(1)
                    }
                }
                Spacer()
                if queueCount > 1 {
                    Text("1/\(queueCount)")
                        .font(.caption2.monospacedDigit().weight(.semibold))
                        .padding(.horizontal, 7)
                        .padding(.vertical, 3)
                        .background(Color.orange.opacity(0.18), in: Capsule())
                        .foregroundStyle(.orange)
                }
            }

            Text(approval.summary)
                .font(.footnote.monospaced())
                .padding(10)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(Color(.secondarySystemBackground), in: RoundedRectangle(cornerRadius: 10))

            if let detail = approval.detail, !detail.isEmpty {
                Text(detail)
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .lineLimit(4)
            }

            if showReasonField && approval.allowReason == true {
                TextField(
                    L10n.t("可选：告诉 Bot 拒绝原因…", "Optional reason for denying…"),
                    text: $denyReason
                )
                .font(.footnote)
                .padding(9)
                .background(Color(.secondarySystemBackground), in: RoundedRectangle(cornerRadius: 8))
            }

            HStack(spacing: 8) {
                ForEach(approval.options) { option in
                    Button {
                        submit(option: option)
                    } label: {
                        Text(option.label)
                            .font(.footnote.weight(.semibold))
                            .lineLimit(1)
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, 9)
                    }
                    .buttonStyle(.borderedProminent)
                    .tint(buttonTint(for: option))
                    .disabled(submitting)
                }
            }

            if approval.allowReason == true {
                Button {
                    withAnimation(.easeInOut(duration: 0.15)) {
                        showReasonField.toggle()
                    }
                } label: {
                    Text(showReasonField
                         ? L10n.t("收起原因备注", "Hide note")
                         : L10n.t("拒绝时附带原因", "Add reason when denying"))
                    .font(.caption2)
                    .foregroundStyle(.secondary)
                }
                .buttonStyle(.plain)
            }
        }
        .padding(14)
        .background(Color(.systemBackground), in: RoundedRectangle(cornerRadius: 16))
        .overlay(
            RoundedRectangle(cornerRadius: 16)
                .stroke(Color.orange.opacity(0.55), lineWidth: 1.2)
        )
        .shadow(color: .black.opacity(0.08), radius: 10, y: 2)
    }

    private func buttonTint(for option: RemoteApprovalOption) -> Color {
        if option.isReject { return .red }
        if option.kind == "allow_always" { return .blue }
        if option.isAllow { return .green }
        return .accentColor
    }

    private func submit(option: RemoteApprovalOption) {
        guard !submitting else { return }
        submitting = true
        UIImpactFeedbackGenerator(style: option.isReject ? .rigid : .medium).impactOccurred()
        let reasonText = (option.isReject && !denyReason.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            ? denyReason.trimmingCharacters(in: .whitespacesAndNewlines)
            : nil
        Task {
            await onReply(option.id, reasonText)
            submitting = false
            denyReason = ""
            showReasonField = false
        }
    }
}
