import PigProtocol
import PigStore
import SwiftUI

struct HostSettingsSheet: View {
    @Bindable var store: BotStore
    @Environment(\.dismiss) private var dismiss
    @State private var showAddPairing = false
    @State private var hostPendingRemoval: PairedHostProfile?

    var body: some View {
        NavigationStack {
            List {
                if store.isDemoMode {
                    Section(L10n.t("当前模式", "Current Mode")) {
                        Label(L10n.t("离线演示模式", "Offline Demo Mode"), systemImage: "play.circle.fill")
                            .foregroundStyle(.orange)
                        Button(L10n.t("退出体验并配对电脑", "Exit Demo & Pair Mac")) {
                            dismiss()
                            store.exitDemoMode()
                        }
                    }
                }

                Section(L10n.t("已配对的电脑", "Paired Macs")) {
                    if store.hosts.isEmpty {
                        Text(L10n.t("尚未配对任何桌面主机", "No paired desktops yet"))
                            .font(.footnote)
                            .foregroundStyle(.secondary)
                    } else {
                        ForEach(store.hosts) { host in
                            let isCurrent = !store.isDemoMode && store.activeHost?.hostId == host.hostId
                            HStack {
                                Button {
                                    Task {
                                        await store.connect(to: host)
                                        dismiss()
                                    }
                                } label: {
                                    VStack(alignment: .leading, spacing: 3) {
                                        HStack(spacing: 6) {
                                            Text(host.hostName)
                                                .font(.subheadline.weight(.medium))
                                                .foregroundStyle(.primary)
                                            if isCurrent && store.phase == .connected {
                                                Circle()
                                                    .fill(Color.green)
                                                    .frame(width: 7, height: 7)
                                            }
                                        }
                                        Text(host.endpoints.first ?? "")
                                            .font(.caption2.monospaced())
                                            .foregroundStyle(.secondary)
                                            .lineLimit(1)
                                    }
                                }
                                Spacer()
                                Button(role: .destructive) {
                                    hostPendingRemoval = host
                                } label: {
                                    Image(systemName: "trash")
                                        .font(.caption)
                                }
                                .buttonStyle(.borderless)
                            }
                        }
                    }

                    Button {
                        showAddPairing = true
                    } label: {
                        Label(L10n.t("扫码配对新电脑", "Scan QR to Pair Mac"), systemImage: "qrcode.viewfinder")
                    }
                }

                if !store.isDemoMode, store.activeHost != nil {
                    Section(L10n.t("连接操作", "Connection")) {
                        if store.phase.isRevoked {
                            Button {
                                showAddPairing = true
                            } label: {
                                Label(L10n.t("重新扫码配对此电脑", "Scan QR to Re-pair This Mac"), systemImage: "qrcode.viewfinder")
                            }
                        } else {
                            Button {
                                Task {
                                    await store.reconnectActiveHost()
                                    if store.phase == .connected {
                                        dismiss()
                                    }
                                }
                            } label: {
                                Label(L10n.t("立即重新连接", "Reconnect Now"), systemImage: "arrow.clockwise")
                            }
                            .disabled(store.phase.isBusyConnecting)
                        }
                    }
                }
            }
            .navigationTitle(L10n.t("主机与连接", "Hosts & Connection"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button(L10n.t("完成", "Done")) { dismiss() }
                }
            }
            .sheet(isPresented: $showAddPairing) {
                PairingView(store: store, isModal: true)
            }
            .confirmationDialog(
                L10n.t("取消配对此电脑？", "Unpair this Mac?"),
                isPresented: Binding(
                    get: { hostPendingRemoval != nil },
                    set: { if !$0 { hostPendingRemoval = nil } }
                ),
                titleVisibility: .visible
            ) {
                Button(L10n.t("取消配对", "Unpair"), role: .destructive) {
                    if let target = hostPendingRemoval {
                        store.unpairHost(target.hostId)
                        hostPendingRemoval = nil
                    }
                }
                Button(L10n.t("取消", "Cancel"), role: .cancel) {
                    hostPendingRemoval = nil
                }
            }
        }
    }
}
