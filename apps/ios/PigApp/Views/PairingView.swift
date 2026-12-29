import PigStore
import SwiftUI
import UIKit

struct PairingView: View {
    @Bindable var store: BotStore
    let isModal: Bool
    @Environment(\.dismiss) private var dismiss

    @State private var showScanner = false
    @State private var showManualEntry = false
    @State private var manualUri = ""

    private var deviceName: String {
        DeviceIdentity.displayName
    }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(spacing: 24) {
                    VStack(spacing: 12) {
                        Image(systemName: "sparkles.rectangle.stack.fill")
                            .font(.system(size: 52))
                            .foregroundStyle(.tint)
                            .padding(.top, 20)

                        Text("Pig")
                            .font(.largeTitle.bold())

                        Text(L10n.t(
                            "连接你的电脑端 Pig，随时随地与 Bot 对话、查看任务进度并审批权限。",
                            "Connect to Pig Desktop to chat with Bot, track background tasks, and approve requests anywhere."
                        ))
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                        .multilineTextAlignment(.center)
                        .padding(.horizontal, 12)
                    }

                    if let error = store.lastError {
                        HStack(alignment: .top, spacing: 10) {
                            Image(systemName: "exclamationmark.triangle.fill")
                                .foregroundStyle(.orange)
                            Text(error)
                                .font(.footnote)
                                .foregroundStyle(.primary)
                            Spacer(minLength: 0)
                        }
                        .padding(12)
                        .background(Color.orange.opacity(0.12), in: RoundedRectangle(cornerRadius: 12))
                    }

                    VStack(spacing: 12) {
                        Button {
                            showScanner = true
                        } label: {
                            HStack(spacing: 8) {
                                if store.phase == .pairing {
                                    ProgressView().tint(.white)
                                } else {
                                    Image(systemName: "qrcode.viewfinder")
                                }
                                Text(store.phase == .pairing
                                     ? L10n.t("正在配对…", "Pairing…")
                                     : L10n.t("扫描桌面端二维码", "Scan Desktop QR Code"))
                                .fontWeight(.semibold)
                            }
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, 14)
                        }
                        .buttonStyle(.borderedProminent)
                        .disabled(store.phase == .pairing)

                        Button {
                            showManualEntry.toggle()
                        } label: {
                            Text(L10n.t("粘贴配对链接（Tailscale / 手动）", "Paste Pairing Link (Tailscale / Manual)"))
                                .font(.subheadline)
                                .frame(maxWidth: .infinity)
                                .padding(.vertical, 10)
                        }
                        .buttonStyle(.bordered)
                    }

                    if showManualEntry {
                        VStack(alignment: .leading, spacing: 10) {
                            Text(L10n.t("配对链接 (pig://pair?d=...)", "Pairing URI (pig://pair?d=...)"))
                                .font(.caption)
                                .foregroundStyle(.secondary)
                            TextField("pig://pair?d=...", text: $manualUri, axis: .vertical)
                                .textInputAutocapitalization(.never)
                                .autocorrectionDisabled()
                                .font(.footnote.monospaced())
                                .lineLimit(2...5)
                                .padding(10)
                                .background(Color(.secondarySystemBackground), in: RoundedRectangle(cornerRadius: 10))

                            HStack {
                                Button(L10n.t("从剪贴板粘贴", "Paste from Clipboard")) {
                                    if let pasted = UIPasteboard.general.string {
                                        manualUri = pasted
                                    }
                                }
                                .font(.footnote)

                                Spacer()

                                Button(L10n.t("配对并连接", "Pair & Connect")) {
                                    let uri = manualUri
                                    Task {
                                        await store.pair(uri: uri, deviceName: deviceName)
                                        if store.phase == .connected && isModal {
                                            dismiss()
                                        }
                                    }
                                }
                                .buttonStyle(.borderedProminent)
                                .controlSize(.small)
                                .disabled(manualUri.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || store.phase == .pairing)
                            }
                        }
                        .padding(14)
                        .background(Color(.tertiarySystemGroupedBackground), in: RoundedRectangle(cornerRadius: 14))
                    }

                    if !store.discoveredLanHosts.isEmpty {
                        VStack(alignment: .leading, spacing: 8) {
                            Label(
                                L10n.t("局域网内发现的 Pig 桌面端", "Pig Desktop Found on Local Network"),
                                systemImage: "wifi"
                            )
                            .font(.caption.weight(.medium))
                            .foregroundStyle(.secondary)

                            ForEach(store.discoveredLanHosts) { host in
                                HStack {
                                    Image(systemName: "desktopcomputer")
                                        .foregroundStyle(.secondary)
                                    Text(host.name)
                                        .font(.subheadline.weight(.medium))
                                    Spacer()
                                    Text(L10n.t("请扫码配对", "Scan QR"))
                                        .font(.caption)
                                        .foregroundStyle(.secondary)
                                }
                                .padding(12)
                                .background(Color(.secondarySystemBackground), in: RoundedRectangle(cornerRadius: 12))
                            }
                        }
                    }

                    VStack(alignment: .leading, spacing: 8) {
                        Text(L10n.t("如何配对", "How to pair"))
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(.secondary)
                        stepRow("1", L10n.t("在电脑上打开 Pig → 设置 → 移动设备", "Open Pig Desktop → Settings → Mobile"))
                        stepRow("2", L10n.t("开启「远程访问」并点击「生成配对二维码」", "Turn on Remote Access and click Show pairing QR"))
                        stepRow("3", L10n.t("确保手机与电脑在同一 Wi-Fi 或同一 Tailscale 网络后扫码", "Connect to the same Wi-Fi or Tailscale network and scan"))
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(14)
                    .background(Color(.secondarySystemBackground), in: RoundedRectangle(cornerRadius: 14))

                    if !isModal {
                        Button {
                            store.enterDemoMode()
                        } label: {
                            Label(
                                L10n.t("先进入离线演示模式体验", "Try Offline Demo Mode"),
                                systemImage: "play.circle"
                            )
                            .font(.footnote)
                            .foregroundStyle(.secondary)
                        }
                        .padding(.top, 4)
                    }
                }
                .padding(.horizontal, 20)
                .padding(.bottom, 32)
            }
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                if isModal {
                    ToolbarItem(placement: .cancellationAction) {
                        Button(L10n.t("关闭", "Close")) { dismiss() }
                    }
                }
            }
            .sheet(isPresented: $showScanner) {
                QRScannerView { scannedUri in
                    Task {
                        await store.pair(uri: scannedUri, deviceName: deviceName)
                        if store.phase == .connected && isModal {
                            dismiss()
                        }
                    }
                }
            }
            .onAppear { store.startLanDiscovery() }
            .onDisappear { store.stopLanDiscovery() }
        }
    }

    private func stepRow(_ number: String, _ text: String) -> some View {
        HStack(alignment: .top, spacing: 10) {
            Text(number)
                .font(.caption2.bold())
                .frame(width: 18, height: 18)
                .background(Color.accentColor.opacity(0.15), in: Circle())
                .foregroundStyle(.tint)
            Text(text)
                .font(.footnote)
                .foregroundStyle(.secondary)
        }
    }
}
