import ImageIO
import PigProtocol
import PigStore
import SwiftUI
import UIKit

struct TimelineRowView: View {
    let item: RemoteBotTimelineItem
    @Bindable var store: BotStore
    let onSelectTask: (RemoteBotTask) -> Void

    var body: some View {
        switch item.kind {
        case "user":
            userBubble
        case "assistant":
            assistantBubble
        case "system_fallback":
            fallbackCard
        case "ui_card":
            uiCard
        default:
            EmptyView()
        }
    }

    private var userBubble: some View {
        HStack {
            Spacer(minLength: 44)
            VStack(alignment: .trailing, spacing: 6) {
                if let reply = item.replyTo {
                    Text("↩︎ \(reply.excerpt)")
                        .font(.caption2)
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                        .padding(.horizontal, 10)
                        .padding(.vertical, 4)
                        .background(Color(.tertiarySystemFill), in: Capsule())
                }

                VStack(alignment: .leading, spacing: 8) {
                    if let images = item.images, !images.isEmpty {
                        HStack(spacing: 6) {
                            ForEach(images) { media in
                                RemoteMediaThumbnail(media: media, store: store)
                            }
                        }
                    }
                    if let text = item.text, !text.isEmpty {
                        Text(text)
                            .font(.body)
                            .foregroundStyle(.white)
                            .textSelection(.enabled)
                    }
                }
                .padding(.horizontal, 14)
                .padding(.vertical, 10)
                .background(Color.accentColor, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
                .contextMenu { reactionMenu }

                reactionsStrip
            }
        }
    }

    private var assistantBubble: some View {
        HStack(alignment: .top) {
            VStack(alignment: .leading, spacing: 8) {
                if let content = item.content, !content.isEmpty {
                    MarkdownBlocksView(markdown: content)
                }

                if let attachments = item.attachments, !attachments.isEmpty {
                    VStack(alignment: .leading, spacing: 6) {
                        ForEach(Array(attachments.enumerated()), id: \.offset) { _, att in
                            if let media = att.media {
                                RemoteMediaThumbnail(media: media, store: store)
                            } else {
                                HStack(spacing: 6) {
                                    Image(systemName: "doc")
                                        .font(.caption)
                                        .foregroundStyle(.secondary)
                                    Text(att.name)
                                        .font(.caption.monospaced())
                                        .lineLimit(1)
                                }
                                .padding(.horizontal, 10)
                                .padding(.vertical, 6)
                                .background(Color(.secondarySystemBackground), in: RoundedRectangle(cornerRadius: 8))
                            }
                        }
                    }
                }

                if let taskIds = item.taskIds, !taskIds.isEmpty {
                    let matchedTasks = taskIds.compactMap { id in
                        store.tasks.first(where: { $0.taskId == id })
                    }
                    if !matchedTasks.isEmpty {
                        VStack(alignment: .leading, spacing: 6) {
                            ForEach(matchedTasks) { task in
                                Button {
                                    onSelectTask(task)
                                } label: {
                                    HStack(spacing: 8) {
                                        Image(systemName: taskIcon(task.status))
                                            .foregroundStyle(taskColor(task.status))
                                            .font(.caption)
                                        VStack(alignment: .leading, spacing: 2) {
                                            Text(task.title)
                                                .font(.caption.weight(.semibold))
                                                .foregroundStyle(.primary)
                                                .lineLimit(1)
                                            Text("\(task.projectName) · \(task.status)")
                                                .font(.caption2)
                                                .foregroundStyle(.secondary)
                                        }
                                        Spacer()
                                        Image(systemName: "chevron.right")
                                            .font(.caption2)
                                            .foregroundStyle(.tertiary)
                                    }
                                    .padding(10)
                                    .background(Color(.secondarySystemBackground), in: RoundedRectangle(cornerRadius: 12))
                                }
                                .buttonStyle(.plain)
                            }
                        }
                    }
                }

                reactionsStrip
            }
            .padding(.horizontal, 14)
            .padding(.vertical, 10)
            .background(Color(.secondarySystemGroupedBackground), in: RoundedRectangle(cornerRadius: 18, style: .continuous))
            .contextMenu { reactionMenu }

            Spacer(minLength: 28)
        }
    }

    private var fallbackCard: some View {
        HStack(alignment: .top, spacing: 10) {
            Image(systemName: "info.circle.fill")
                .foregroundStyle(.orange)
            VStack(alignment: .leading, spacing: 6) {
                Text(item.text ?? "")
                    .font(.footnote)
                if item.retryable == true {
                    Button(L10n.t("重试", "Retry")) {
                        Task { await store.retryLastMessage() }
                    }
                    .font(.caption.weight(.semibold))
                    .buttonStyle(.bordered)
                    .controlSize(.mini)
                }
            }
            Spacer(minLength: 0)
        }
        .padding(12)
        .background(Color.orange.opacity(0.1), in: RoundedRectangle(cornerRadius: 12))
    }

    private var uiCard: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 6) {
                Image(systemName: "square.grid.2x2")
                    .foregroundStyle(.tint)
                Text(item.card?.title ?? "Widget")
                    .font(.subheadline.weight(.semibold))
            }
            if let desc = item.card?.description, !desc.isEmpty {
                Text(desc)
                    .font(.footnote)
                    .foregroundStyle(.secondary)
            }
            if item.card?.hasHtml == true {
                Text(L10n.t("此交互画布请在 Pig 桌面端查看完整内容。", "Open Pig Desktop to view this interactive HTML canvas."))
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
        }
        .padding(12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color(.secondarySystemBackground), in: RoundedRectangle(cornerRadius: 14))
    }

    @ViewBuilder
    private var reactionsStrip: some View {
        if let reactions = item.reactions, !reactions.isEmpty {
            HStack(spacing: 4) {
                ForEach(Array(reactions.enumerated()), id: \.offset) { _, r in
                    Text(r.emoji)
                        .font(.caption)
                        .padding(.horizontal, 6)
                        .padding(.vertical, 2)
                        .background(Color(.tertiarySystemFill), in: Capsule())
                }
            }
        }
    }

    @ViewBuilder
    private var reactionMenu: some View {
        Button {
            store.replyTarget = item
        } label: {
            Label(L10n.t("引用回复", "Reply"), systemImage: "arrowshape.turn.up.left")
        }
        Button {
            UIPasteboard.general.string = item.displayText
        } label: {
            Label(L10n.t("复制文本", "Copy"), systemImage: "doc.on.doc")
        }
        Divider()
        ForEach(RemoteProtocolConstants.reactionEmojis, id: \.self) { emoji in
            Button(emoji) {
                Task { await store.toggleReaction(messageId: item.id, emoji: emoji) }
            }
        }
    }

    private func taskIcon(_ status: String) -> String {
        switch status {
        case "completed": return "checkmark.circle.fill"
        case "failed": return "xmark.circle.fill"
        case "blocked_approval": return "exclamationmark.shield.fill"
        case "stopped", "interrupted": return "stop.circle.fill"
        default: return "bolt.circle.fill"
        }
    }

    private func taskColor(_ status: String) -> Color {
        switch status {
        case "completed": return .green
        case "failed": return .red
        case "blocked_approval": return .orange
        case "stopped", "interrupted": return .secondary
        default: return .blue
        }
    }
}

private struct RemoteMediaThumbnail: View {
    let media: RemoteMediaRef
    @Bindable var store: BotStore

    var body: some View {
        Group {
            if let data = store.mediaCache[media.id] {
                if media.mimeType.lowercased() == "image/gif", let animated = decodeAnimatedGif(data) {
                    AnimatedGifView(image: animated)
                        .aspectRatio(animated.size, contentMode: .fit)
                        .frame(maxWidth: 260, maxHeight: 260)
                        .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
                } else if let uiImage = UIImage(data: data) {
                    Image(uiImage: uiImage)
                        .resizable()
                        .aspectRatio(contentMode: .fit)
                        .frame(maxWidth: 260, maxHeight: 260)
                        .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
                }
            } else {
                ZStack {
                    RoundedRectangle(cornerRadius: 12, style: .continuous)
                        .fill(Color(.tertiarySystemFill))
                        .frame(width: 160, height: 110)
                    ProgressView()
                }
                .task(id: media.id) {
                    await store.loadMediaIfNeeded(mediaId: media.id)
                }
            }
        }
    }

    private func decodeAnimatedGif(_ data: Data) -> UIImage? {
        guard let source = CGImageSourceCreateWithData(data as CFData, nil) else { return nil }
        let count = CGImageSourceGetCount(source)
        guard count > 1 else { return UIImage(data: data) }
        var frames: [UIImage] = []
        var totalDuration: Double = 0
        for index in 0..<count {
            guard let cg = CGImageSourceCreateImageAtIndex(source, index, nil) else { continue }
            frames.append(UIImage(cgImage: cg))
            totalDuration += gifFrameDelay(source: source, index: index)
        }
        guard !frames.isEmpty else { return nil }
        return UIImage.animatedImage(with: frames, duration: max(totalDuration, 0.1))
    }

    private func gifFrameDelay(source: CGImageSource, index: Int) -> Double {
        guard let props = CGImageSourceCopyPropertiesAtIndex(source, index, nil) as? [CFString: Any],
              let gifProps = props[kCGImagePropertyGIFDictionary] as? [CFString: Any]
        else { return 0.1 }
        let unclamped = gifProps[kCGImagePropertyGIFUnclampedDelayTime] as? Double
        let clamped = gifProps[kCGImagePropertyGIFDelayTime] as? Double
        let delay = unclamped ?? clamped ?? 0.1
        return delay < 0.02 ? 0.1 : delay
    }
}

private struct AnimatedGifView: UIViewRepresentable {
    let image: UIImage

    func makeUIView(context: Context) -> UIImageView {
        let view = UIImageView(image: image)
        view.contentMode = .scaleAspectFit
        view.clipsToBounds = true
        view.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        view.setContentCompressionResistancePriority(.defaultLow, for: .vertical)
        return view
    }

    func updateUIView(_ uiView: UIImageView, context: Context) {
        if uiView.image !== image {
            uiView.image = image
        }
    }
}
