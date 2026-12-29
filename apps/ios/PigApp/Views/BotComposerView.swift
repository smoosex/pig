import PhotosUI
import PigProtocol
import PigStore
import SwiftUI
import UIKit

struct BotComposerView: View {
    @Bindable var store: BotStore
    var isFocused: FocusState<Bool>.Binding

    @State private var draft = ""
    @State private var selectedPhotoItems: [PhotosPickerItem] = []
    @State private var attachedImages: [(id: UUID, image: UIImage, payload: RemoteSendImageInput)] = []
    @State private var sending = false

    private var canSend: Bool {
        !sending && (!draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !attachedImages.isEmpty)
    }

    var body: some View {
        VStack(spacing: 8) {
            if let reply = store.replyTarget {
                HStack(spacing: 8) {
                    Capsule()
                        .fill(Color.accentColor)
                        .frame(width: 2.5, height: 16)
                    Text(reply.displayText)
                        .font(.caption)
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                    Spacer(minLength: 4)
                    Button {
                        store.replyTarget = nil
                    } label: {
                        Image(systemName: "xmark")
                            .font(.caption2.weight(.semibold))
                            .foregroundStyle(.secondary)
                            .frame(width: 20, height: 20)
                            .background(Color(.tertiarySystemFill), in: Circle())
                    }
                    .buttonStyle(.plain)
                }
                .padding(.horizontal, 12)
                .padding(.vertical, 7)
                .background(.ultraThinMaterial, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                .overlay(
                    RoundedRectangle(cornerRadius: 14, style: .continuous)
                        .stroke(Color(.separator).opacity(0.35), lineWidth: 0.5)
                )
            }

            VStack(alignment: .leading, spacing: 8) {
                if !attachedImages.isEmpty {
                    ScrollView(.horizontal, showsIndicators: false) {
                        HStack(spacing: 8) {
                            ForEach(attachedImages, id: \.id) { item in
                                ZStack(alignment: .topTrailing) {
                                    Image(uiImage: item.image)
                                        .resizable()
                                        .scaledToFill()
                                        .frame(width: 60, height: 60)
                                        .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
                                    Button {
                                        attachedImages.removeAll { $0.id == item.id }
                                    } label: {
                                        Image(systemName: "xmark.circle.fill")
                                            .font(.caption)
                                            .symbolRenderingMode(.palette)
                                            .foregroundStyle(.white, .black.opacity(0.75))
                                    }
                                    .offset(x: 4, y: -4)
                                }
                            }
                        }
                        .padding(.horizontal, 12)
                        .padding(.top, 10)
                    }
                }

                HStack(alignment: .bottom, spacing: 8) {
                    PhotosPicker(selection: $selectedPhotoItems, maxSelectionCount: 4, matching: .images) {
                        Image(systemName: "plus")
                            .font(.system(size: 16, weight: .medium))
                            .foregroundStyle(.secondary)
                            .frame(width: 32, height: 32)
                            .background(Color(.tertiarySystemFill), in: Circle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(L10n.t("添加图片", "Attach Photo"))
                    .onChange(of: selectedPhotoItems) { _, newItems in
                        loadPickedPhotos(newItems)
                    }

                    TextField(
                        L10n.t("给 Bot 发消息…", "Message Pig Bot…"),
                        text: $draft,
                        axis: .vertical
                    )
                    .font(.body)
                    .lineLimit(1...6)
                    .focused(isFocused)
                    .padding(.vertical, 6)

                    if store.streaming && !canSend {
                        Button {
                            Task { await store.abortTurn() }
                        } label: {
                            Image(systemName: "stop.fill")
                                .font(.system(size: 12, weight: .bold))
                                .foregroundStyle(.white)
                                .frame(width: 32, height: 32)
                                .background(Color.red, in: Circle())
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel(L10n.t("停止回复", "Stop"))
                    } else {
                        Button {
                            sendNow()
                        } label: {
                            Image(systemName: "arrow.up")
                                .font(.system(size: 15, weight: .bold))
                                .foregroundStyle(canSend ? Color.white : Color(.tertiaryLabel))
                                .frame(width: 32, height: 32)
                                .background(
                                    canSend ? Color.accentColor : Color(.tertiarySystemFill),
                                    in: Circle()
                                )
                        }
                        .buttonStyle(.plain)
                        .disabled(!canSend)
                        .animation(.easeOut(duration: 0.14), value: canSend)
                        .accessibilityLabel(L10n.t("发送", "Send"))
                    }
                }
                .padding(.horizontal, 8)
                .padding(.vertical, 7)
            }
            .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 24, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: 24, style: .continuous)
                    .stroke(Color(.separator).opacity(0.4), lineWidth: 0.5)
            )
            .shadow(color: .black.opacity(0.12), radius: 10, y: 3)
        }
        .padding(.horizontal, 12)
        .padding(.top, 6)
        .padding(.bottom, 8)
    }

    private func sendNow() {
        let text = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        let images = attachedImages.map(\.payload)
        guard !text.isEmpty || !images.isEmpty else { return }
        draft = ""
        attachedImages = []
        selectedPhotoItems = []
        sending = true
        UIImpactFeedbackGenerator(style: .light).impactOccurred()
        Task {
            await store.sendMessage(text: text, images: images)
            sending = false
        }
    }

    private func loadPickedPhotos(_ items: [PhotosPickerItem]) {
        guard !items.isEmpty else { return }
        Task {
            var loaded: [(id: UUID, image: UIImage, payload: RemoteSendImageInput)] = []
            for item in items {
                if let data = try? await item.loadTransferable(type: Data.self),
                   let uiImage = UIImage(data: data),
                   let jpeg = uiImage.jpegData(compressionQuality: 0.82)
                {
                    loaded.append((
                        id: UUID(),
                        image: uiImage,
                        payload: RemoteSendImageInput(mimeType: "image/jpeg", data: jpeg.base64EncodedString())
                    ))
                }
            }
            attachedImages = loaded
        }
    }
}
