import PigProtocol
import PigStore
import SwiftUI
import UIKit

private enum ModelScopeFilter: String, CaseIterable {
    case scoped
    case all
}

struct ModelPickerSheet: View {
    @Bindable var store: BotStore
    @Environment(\.dismiss) private var dismiss

    @State private var searchText = ""
    @State private var scopeFilter: ModelScopeFilter = .scoped
    @State private var didInitFilter = false
    @State private var switchingModelKey: String?

    private var activeModelKey: String? {
        guard let provider = store.controls?.provider, let id = store.controls?.modelId else { return nil }
        return "\(provider)/\(id)"
    }

    private var scopedModels: [RemoteModelOption] {
        guard store.hasModelScope else { return store.availableModels }
        let byKey = Dictionary(uniqueKeysWithValues: store.availableModels.map { ($0.id, $0) })
        return store.scopedModelKeys.compactMap { byKey[$0] }
    }

    private var effectiveScopedMode: Bool {
        store.hasModelScope && scopeFilter == .scoped
    }

    private var baseModels: [RemoteModelOption] {
        effectiveScopedMode ? scopedModels : store.availableModels
    }

    private var filteredModels: [RemoteModelOption] {
        let q = searchText.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard !q.isEmpty else { return baseModels }
        let tokens = q.split(separator: " ").map(String.init)
        return baseModels.filter { model in
            let haystack = "\(model.name) \(model.modelId) \(model.providerName ?? "") \(model.provider)".lowercased()
            return tokens.allSatisfy { haystack.contains($0) }
        }
    }

    private var groupedProviders: [(provider: String, models: [RemoteModelOption])] {
        var order: [String] = []
        var map: [String: [RemoteModelOption]] = [:]
        for model in filteredModels {
            let title = model.providerName?.isEmpty == false ? model.providerName! : model.provider
            if map[title] == nil {
                order.append(title)
            }
            map[title, default: []].append(model)
        }
        let activeProviderTitle: String? = {
            guard let key = activeModelKey,
                  let active = store.availableModels.first(where: { $0.id == key })
            else { return nil }
            return active.providerName?.isEmpty == false ? active.providerName! : active.provider
        }()
        let sortedOrder = order.sorted { lhs, rhs in
            if lhs == activeProviderTitle { return true }
            if rhs == activeProviderTitle { return false }
            return lhs.localizedCaseInsensitiveCompare(rhs) == .orderedAscending
        }
        return sortedOrder.map { ($0, map[$0] ?? []) }
    }

    var body: some View {
        NavigationStack {
            VStack(spacing: 0) {
                searchAndScopeHeader

                Divider()

                modelListBody
            }
            .background(Color(.systemGroupedBackground))
            .safeAreaInset(edge: .bottom, spacing: 0) {
                if let controls = store.controls, !controls.thinkingLevels.isEmpty {
                    thinkingBar(controls: controls)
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
                if !didInitFilter {
                    didInitFilter = true
                    scopeFilter = store.hasModelScope ? .scoped : .all
                }
            }
        }
    }

    private var searchAndScopeHeader: some View {
        VStack(spacing: 10) {
            HStack(spacing: 8) {
                Image(systemName: "magnifyingglass")
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
                TextField(
                    L10n.t("搜索模型名称、ID 或供应商…", "Search models or providers…"),
                    text: $searchText
                )
                .font(.subheadline)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                if !searchText.isEmpty {
                    Button {
                        searchText = ""
                    } label: {
                        Image(systemName: "xmark.circle.fill")
                            .font(.subheadline)
                            .foregroundStyle(.tertiary)
                    }
                    .buttonStyle(.plain)
                }
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 9)
            .background(Color(.secondarySystemGroupedBackground), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: 12, style: .continuous)
                    .stroke(Color(.separator).opacity(0.35), lineWidth: 0.5)
            )

            if store.hasModelScope {
                Picker("", selection: $scopeFilter) {
                    Text(L10n.t("常用范围 (\(scopedModels.count))", "Scoped (\(scopedModels.count))"))
                        .tag(ModelScopeFilter.scoped)
                    Text(L10n.t("全部模型 (\(store.availableModels.count))", "All (\(store.availableModels.count))"))
                        .tag(ModelScopeFilter.all)
                }
                .pickerStyle(.segmented)
            }
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 10)
        .background(Color(.systemGroupedBackground))
    }

    @ViewBuilder
    private var modelListBody: some View {
        if store.availableModels.isEmpty {
            VStack(spacing: 10) {
                ProgressView()
                Text(L10n.t("正在加载可用模型…", "Loading available models…"))
                    .font(.footnote)
                    .foregroundStyle(.secondary)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        } else if filteredModels.isEmpty {
            VStack(spacing: 12) {
                Image(systemName: searchText.isEmpty ? "tray" : "magnifyingglass")
                    .font(.title2)
                    .foregroundStyle(.tertiary)
                Text(searchText.isEmpty
                     ? L10n.t("当前范围下没有可用模型", "No models in current scope")
                     : L10n.t("没有找到匹配的模型", "No matching models"))
                .font(.subheadline)
                .foregroundStyle(.secondary)
                if effectiveScopedMode {
                    Button(L10n.t("切换到全部模型", "Show All Models")) {
                        scopeFilter = .all
                    }
                    .font(.footnote.weight(.medium))
                    .buttonStyle(.bordered)
                    .controlSize(.small)
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        } else {
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 14) {
                    if effectiveScopedMode && searchText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                        // Preserve the user's configured scoped model order in one clean card.
                        modelSectionCard(models: filteredModels, showProviderSubtitle: true)
                    } else {
                        ForEach(groupedProviders, id: \.provider) { group in
                            VStack(alignment: .leading, spacing: 6) {
                                HStack {
                                    Text(group.provider)
                                        .font(.caption.weight(.semibold))
                                        .foregroundStyle(.secondary)
                                    Text("\(group.models.count)")
                                        .font(.caption2.monospacedDigit())
                                        .foregroundStyle(.tertiary)
                                }
                                .padding(.horizontal, 6)

                                modelSectionCard(models: group.models, showProviderSubtitle: false)
                            }
                        }
                    }
                }
                .padding(.horizontal, 16)
                .padding(.vertical, 12)
            }
            .scrollDismissesKeyboard(.immediately)
        }
    }

    private func modelSectionCard(models: [RemoteModelOption], showProviderSubtitle: Bool) -> some View {
        VStack(spacing: 0) {
            ForEach(Array(models.enumerated()), id: \.element.id) { index, model in
                modelRow(model, showProviderSubtitle: showProviderSubtitle)
                if index < models.count - 1 {
                    Divider()
                        .padding(.leading, 14)
                }
            }
        }
        .background(Color(.secondarySystemGroupedBackground), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 14, style: .continuous)
                .stroke(Color(.separator).opacity(0.28), lineWidth: 0.5)
        )
    }

    private func modelRow(_ model: RemoteModelOption, showProviderSubtitle: Bool) -> some View {
        let selected = activeModelKey == model.id
        let isSwitching = switchingModelKey == model.id

        return Button {
            guard switchingModelKey == nil else { return }
            UIImpactFeedbackGenerator(style: .light).impactOccurred()
            switchingModelKey = model.id
            Task {
                await store.setModel(provider: model.provider, modelId: model.modelId)
                switchingModelKey = nil
                dismiss()
            }
        } label: {
            HStack(spacing: 10) {
                VStack(alignment: .leading, spacing: 3) {
                    HStack(spacing: 6) {
                        Text(model.name)
                            .font(.subheadline.weight(selected ? .semibold : .regular))
                            .foregroundStyle(.primary)
                            .lineLimit(1)

                        if model.reasoning {
                            Image(systemName: "brain")
                                .font(.caption2)
                                .foregroundStyle(.secondary)
                        }
                    }

                    if showProviderSubtitle {
                        Text(model.providerName ?? model.provider)
                            .font(.caption)
                            .foregroundStyle(.secondary)
                            .lineLimit(1)
                    } else if model.modelId != model.name {
                        Text(model.modelId)
                            .font(.caption2.monospaced())
                            .foregroundStyle(.tertiary)
                            .lineLimit(1)
                    }
                }

                Spacer(minLength: 8)

                if isSwitching {
                    ProgressView()
                        .controlSize(.small)
                } else if selected {
                    Image(systemName: "checkmark.circle.fill")
                        .font(.body)
                        .foregroundStyle(Color.accentColor)
                }
            }
            .padding(.horizontal, 14)
            .padding(.vertical, 11)
            .background(selected ? Color.accentColor.opacity(0.10) : Color.clear)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }

    private func thinkingBar(controls: RemoteBotControls) -> some View {
        ThinkingEffortSlider(
            levels: controls.thinkingLevels,
            selectedLevel: controls.thinkingLevel,
            modelName: controls.modelName
        ) { nextLevel in
            Task { await store.setThinking(level: nextLevel) }
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 12)
        .background(.ultraThinMaterial, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 18, style: .continuous)
                .stroke(Color(.separator).opacity(0.32), lineWidth: 0.5)
        )
        .shadow(color: .black.opacity(0.14), radius: 10, y: 3)
        .padding(.horizontal, 16)
        .padding(.top, 6)
        .padding(.bottom, 6)
    }
}

/// Tactile, glowing stepped energy bar inspired by Codex's reasoning effort slider.
/// Supports smooth 120Hz dragging, tap-to-jump, progressive thermal color gradients, and Taptic ticks.
private struct ThinkingEffortSlider: View {
    let levels: [String]
    let selectedLevel: String
    let modelName: String?
    let onCommit: (String) -> Void

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var dragFraction: CGFloat?
    @State private var hoverIndex: Int?
    @State private var sheenPhase: CGFloat = -0.6

    private var committedIndex: Int {
        max(0, levels.firstIndex(of: selectedLevel) ?? 0)
    }

    private var activeIndex: Int {
        hoverIndex ?? committedIndex
    }

    private var activeLevel: String {
        guard activeIndex >= 0, activeIndex < levels.count else { return selectedLevel }
        return levels[activeIndex]
    }

    private var isDragging: Bool {
        dragFraction != nil
    }

    private func fractionForIndex(_ index: Int) -> CGFloat {
        guard levels.count > 1 else { return 1.0 }
        // Reserve a small visible base fill even at index 0 unless level is "off".
        let normalized = CGFloat(index) / CGFloat(levels.count - 1)
        if levels[index] == "off" { return 0.08 }
        return 0.14 + normalized * 0.86
    }

    private var currentFillFraction: CGFloat {
        if let drag = dragFraction {
            return min(max(drag, 0.08), 1.0)
        }
        return fractionForIndex(committedIndex)
    }

    private var intensityRatio: CGFloat {
        guard levels.count > 1 else { return 0.5 }
        return CGFloat(activeIndex) / CGFloat(levels.count - 1)
    }

    private var gradientColors: [Color] {
        switch activeLevel {
        case "off":
            return [Color(.systemGray3), Color(.systemGray2)]
        case "minimal", "low":
            return [Color(red: 0.22, green: 0.74, blue: 0.97), Color(red: 0.05, green: 0.58, blue: 0.92)]
        case "medium":
            return [Color(red: 0.22, green: 0.74, blue: 0.97), Color(red: 0.23, green: 0.51, blue: 0.98)]
        case "high":
            return [Color(red: 0.23, green: 0.51, blue: 0.98), Color(red: 0.55, green: 0.36, blue: 0.96)]
        case "xhigh":
            return [Color(red: 0.39, green: 0.40, blue: 0.95), Color(red: 0.75, green: 0.32, blue: 0.92), Color(red: 0.93, green: 0.29, blue: 0.60)]
        case "max":
            return [Color(red: 0.55, green: 0.36, blue: 0.96), Color(red: 0.96, green: 0.38, blue: 0.24), Color(red: 0.99, green: 0.74, blue: 0.18)]
        default:
            return [Color.accentColor.opacity(0.85), Color.accentColor]
        }
    }

    private var accentHighlightColor: Color {
        gradientColors.last ?? Color.accentColor
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 6) {
                Image(systemName: activeLevel == "off" ? "moon.zzz.fill" : "sparkles")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(accentHighlightColor)
                    .symbolEffect(.bounce, value: activeIndex)

                Text(L10n.t("思考强度", "Thinking Effort"))
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(.secondary)

                Spacer()

                Text(thinkingLabel(activeLevel))
                    .font(.caption.weight(.bold))
                    .foregroundStyle(accentHighlightColor)
                    .padding(.horizontal, 8)
                    .padding(.vertical, 2)
                    .background(accentHighlightColor.opacity(0.14), in: Capsule())
                    .contentTransition(.numericText())
                    .animation(.easeOut(duration: 0.16), value: activeLevel)

                if let modelName, !modelName.isEmpty {
                    Text(modelName)
                        .font(.caption2)
                        .foregroundStyle(.tertiary)
                        .lineLimit(1)
                }
            }

            GeometryReader { geo in
                let width = max(geo.size.width, 1)
                let height: CGFloat = 34
                let fillWidth = max(24, width * currentFillFraction)
                let thumbX = min(max(fillWidth - 11, 11), width - 11)

                ZStack(alignment: .leading) {
                    // Recessed track base
                    RoundedRectangle(cornerRadius: 11, style: .continuous)
                        .fill(Color(.tertiarySystemFill))
                        .overlay(
                            RoundedRectangle(cornerRadius: 11, style: .continuous)
                                .stroke(Color(.separator).opacity(0.32), lineWidth: 0.5)
                        )

                    // Subtle inner tick ruler across the track
                    tickRuler(width: width, height: height)

                    // Glowing energy fill bar
                    ZStack {
                        LinearGradient(
                            colors: gradientColors,
                            startPoint: .leading,
                            endPoint: .trailing
                        )

                        // Soft glass specular top highlight
                        LinearGradient(
                            colors: [.white.opacity(0.28), .white.opacity(0.03), .clear],
                            startPoint: .top,
                            endPoint: .bottom
                        )

                        // Subtle animated light sheen for high/xhigh/max effort
                        if activeLevel != "off" && !reduceMotion {
                            LinearGradient(
                                colors: [.clear, .white.opacity(0.22 + intensityRatio * 0.14), .clear],
                                startPoint: .leading,
                                endPoint: .trailing
                            )
                            .frame(width: 56)
                            .offset(x: sheenPhase * fillWidth)
                        }
                    }
                    .frame(width: fillWidth, height: height)
                    .clipShape(RoundedRectangle(cornerRadius: 11, style: .continuous))
                    .shadow(
                        color: accentHighlightColor.opacity(isDragging ? 0.55 : (0.22 + intensityRatio * 0.22)),
                        radius: isDragging ? 11 : 6,
                        y: 1
                    )
                    .animation(isDragging ? nil : .spring(response: 0.28, dampingFraction: 0.78), value: currentFillFraction)

                    // Crisp glowing handle pill inside fill leading edge
                    Capsule()
                        .fill(Color.white)
                        .frame(width: 4.5, height: isDragging ? 20 : 17)
                        .shadow(color: .black.opacity(0.28), radius: 2, y: 1)
                        .position(x: thumbX, y: height / 2)
                        .animation(.spring(response: 0.22, dampingFraction: 0.72), value: isDragging)
                        .animation(isDragging ? nil : .spring(response: 0.28, dampingFraction: 0.78), value: thumbX)
                }
                .frame(height: height)
                .contentShape(Rectangle())
                .gesture(
                    DragGesture(minimumDistance: 0)
                        .onChanged { value in
                            guard !levels.isEmpty else { return }
                            let raw = min(max(value.location.x / width, 0), 1)
                            dragFraction = raw
                            let idx = nearestIndex(for: raw)
                            if hoverIndex != idx {
                                hoverIndex = idx
                                if idx == levels.count - 1 && levels.count > 1 {
                                    UIImpactFeedbackGenerator(style: .medium).impactOccurred()
                                } else {
                                    UISelectionFeedbackGenerator().selectionChanged()
                                }
                            }
                        }
                        .onEnded { value in
                            guard !levels.isEmpty else { return }
                            let raw = min(max(value.location.x / width, 0), 1)
                            let idx = nearestIndex(for: raw)
                            let chosen = levels[idx]
                            withAnimation(.spring(response: 0.26, dampingFraction: 0.76)) {
                                dragFraction = nil
                                hoverIndex = nil
                            }
                            if chosen != selectedLevel {
                                onCommit(chosen)
                            }
                        }
                )
            }
            .frame(height: 34)
            .onAppear {
                guard !reduceMotion else { return }
                withAnimation(.easeInOut(duration: 2.6).repeatForever(autoreverses: false)) {
                    sheenPhase = 1.6
                }
            }

            // Aligned clickable tick labels beneath track
            HStack(spacing: 0) {
                ForEach(Array(levels.enumerated()), id: \.element) { idx, level in
                    let isActive = idx == activeIndex
                    Button {
                        guard level != selectedLevel else { return }
                        UISelectionFeedbackGenerator().selectionChanged()
                        withAnimation(.spring(response: 0.26, dampingFraction: 0.76)) {
                            onCommit(level)
                        }
                    } label: {
                        Text(thinkingLabel(level))
                            .font(.caption2.weight(isActive ? .semibold : .regular))
                            .foregroundStyle(isActive ? accentHighlightColor : Color(.tertiaryLabel))
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, 2)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                }
            }
        }
    }

    @ViewBuilder
    private func tickRuler(width: CGFloat, height: CGFloat) -> some View {
        let totalTicks = max(levels.count * 4, 12)
        HStack(spacing: 0) {
            ForEach(0...totalTicks, id: \.self) { tick in
                let isMajor = levels.count > 1 && (tick % 4 == 0)
                Capsule()
                    .fill(Color.primary.opacity(isMajor ? 0.16 : 0.07))
                    .frame(width: isMajor ? 1.5 : 1, height: isMajor ? 12 : 7)
                if tick < totalTicks {
                    Spacer(minLength: 0)
                }
            }
        }
        .padding(.horizontal, 12)
        .frame(width: width, height: height)
        .allowsHitTesting(false)
    }

    private func nearestIndex(for fraction: CGFloat) -> Int {
        guard levels.count > 1 else { return 0 }
        let idx = Int((fraction * CGFloat(levels.count - 1)).rounded())
        return min(max(idx, 0), levels.count - 1)
    }

    private func thinkingLabel(_ level: String) -> String {
        switch level {
        case "off": return L10n.t("关", "Off")
        case "minimal": return L10n.t("极低", "Min")
        case "low": return L10n.t("低", "Low")
        case "medium": return L10n.t("中", "Med")
        case "high": return L10n.t("高", "High")
        case "xhigh": return L10n.t("极高", "XHigh")
        case "max": return L10n.t("最大", "Max")
        default: return level
        }
    }
}
