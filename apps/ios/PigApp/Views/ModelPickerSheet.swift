import PigProtocol
import PigStore
import SwiftUI

struct ModelPickerSheet: View {
    @Bindable var store: BotStore
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            List {
                if let controls = store.controls, !controls.thinkingLevels.isEmpty {
                    Section(L10n.t("思考强度", "Thinking Effort")) {
                        Picker(L10n.t("思考强度", "Thinking"), selection: Binding(
                            get: { controls.thinkingLevel },
                            set: { level in
                                Task { await store.setThinking(level: level) }
                            }
                        )) {
                            ForEach(controls.thinkingLevels, id: \.self) { level in
                                Text(level).tag(level)
                            }
                        }
                        .pickerStyle(.segmented)
                    }
                }

                Section(L10n.t("Bot 模型", "Bot Model")) {
                    if store.availableModels.isEmpty {
                        Text(L10n.t("正在加载可用模型…", "Loading available models…"))
                            .font(.footnote)
                            .foregroundStyle(.secondary)
                    } else {
                        ForEach(store.availableModels) { model in
                            let selected = store.controls?.provider == model.provider && store.controls?.modelId == model.modelId
                            Button {
                                Task {
                                    await store.setModel(provider: model.provider, modelId: model.modelId)
                                    dismiss()
                                }
                            } label: {
                                HStack {
                                    VStack(alignment: .leading, spacing: 2) {
                                        Text(model.name)
                                            .font(.subheadline.weight(.medium))
                                            .foregroundStyle(.primary)
                                        Text(model.providerName ?? model.provider)
                                            .font(.caption)
                                            .foregroundStyle(.secondary)
                                    }
                                    Spacer()
                                    if selected {
                                        Image(systemName: "checkmark")
                                            .foregroundStyle(.tint)
                                            .fontWeight(.semibold)
                                    }
                                }
                            }
                        }
                    }
                }
            }
            .navigationTitle(L10n.t("模型与思考", "Model & Thinking"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button(L10n.t("完成", "Done")) { dismiss() }
                }
            }
            .task {
                await store.refreshModels()
            }
        }
    }
}
