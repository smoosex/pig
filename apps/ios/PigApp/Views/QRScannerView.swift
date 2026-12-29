@preconcurrency import AVFoundation
import SwiftUI
import UIKit

struct QRScannerView: View {
    let onScanned: (String) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var cameraDenied = false

    var body: some View {
        NavigationStack {
            ZStack {
                if cameraDenied {
                    ContentUnavailableView(
                        L10n.t("无法访问相机", "Camera Access Needed"),
                        systemImage: "camera.fill",
                        description: Text(L10n.t(
                            "请在系统设置中允许 Pig 使用相机以扫描桌面端配对二维码。",
                            "Allow camera access in Settings to scan the Pig Desktop pairing QR code."
                        ))
                    )
                } else {
                    CameraPreviewRepresentable(onScanned: { value in
                        onScanned(value)
                        dismiss()
                    }, onDenied: {
                        cameraDenied = true
                    })
                    .ignoresSafeArea()

                    VStack {
                        Spacer()
                        RoundedRectangle(cornerRadius: 24)
                            .stroke(Color.white.opacity(0.9), lineWidth: 2.5)
                            .frame(width: 240, height: 240)
                        Spacer()
                        Text(L10n.t(
                            "对准 Pig 桌面端「设置 → 移动设备」中的配对二维码",
                            "Point at the QR code in Pig Desktop → Settings → Mobile"
                        ))
                        .font(.footnote)
                        .foregroundStyle(.white)
                        .padding(.horizontal, 16)
                        .padding(.vertical, 10)
                        .background(.black.opacity(0.65), in: Capsule())
                        .padding(.bottom, 36)
                    }
                }
            }
            .navigationTitle(L10n.t("扫码配对", "Scan QR Code"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(L10n.t("取消", "Cancel")) { dismiss() }
                }
            }
        }
    }
}

private struct CameraPreviewRepresentable: UIViewControllerRepresentable {
    let onScanned: (String) -> Void
    let onDenied: () -> Void

    func makeUIViewController(context: Context) -> QRScannerController {
        let controller = QRScannerController()
        controller.onScanned = onScanned
        controller.onDenied = onDenied
        return controller
    }

    func updateUIViewController(_ uiViewController: QRScannerController, context: Context) {}
}

private final class QRMetadataProxy: NSObject, AVCaptureMetadataOutputObjectsDelegate, @unchecked Sendable {
    private let onCode: @MainActor @Sendable (String) -> Void

    init(onCode: @escaping @MainActor @Sendable (String) -> Void) {
        self.onCode = onCode
    }

    func metadataOutput(
        _ output: AVCaptureMetadataOutput,
        didOutput metadataObjects: [AVMetadataObject],
        from connection: AVCaptureConnection
    ) {
        guard let obj = metadataObjects.first as? AVMetadataMachineReadableCodeObject,
              let value = obj.stringValue,
              !value.isEmpty
        else { return }
        let callback = onCode
        Task { @MainActor in
            callback(value)
        }
    }
}

@MainActor
private final class QRScannerController: UIViewController {
    var onScanned: ((String) -> Void)?
    var onDenied: (() -> Void)?

    private let session = AVCaptureSession()
    private var metadataProxy: QRMetadataProxy?
    private var previewLayer: AVCaptureVideoPreviewLayer?
    private var hasScanned = false

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .black

        switch AVCaptureDevice.authorizationStatus(for: .video) {
        case .authorized:
            configureSession()
        case .notDetermined:
            AVCaptureDevice.requestAccess(for: .video) { [weak self] granted in
                Task { @MainActor [weak self] in
                    if granted {
                        self?.configureSession()
                    } else {
                        self?.onDenied?()
                    }
                }
            }
        default:
            onDenied?()
        }
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        previewLayer?.frame = view.bounds
    }

    override func viewWillDisappear(_ animated: Bool) {
        super.viewWillDisappear(animated)
        stopCaptureSession()
    }

    private func configureSession() {
        guard
            let device = AVCaptureDevice.default(for: .video),
            let input = try? AVCaptureDeviceInput(device: device),
            session.canAddInput(input)
        else {
            onDenied?()
            return
        }
        session.addInput(input)

        let output = AVCaptureMetadataOutput()
        guard session.canAddOutput(output) else { return }
        session.addOutput(output)

        let proxy = QRMetadataProxy { [weak self] value in
            self?.handleScanned(value)
        }
        metadataProxy = proxy
        output.setMetadataObjectsDelegate(proxy, queue: .main)
        output.metadataObjectTypes = [.qr]

        let preview = AVCaptureVideoPreviewLayer(session: session)
        preview.videoGravity = .resizeAspectFill
        preview.frame = view.bounds
        view.layer.addSublayer(preview)
        previewLayer = preview

        let captureSession = session
        DispatchQueue.global(qos: .userInitiated).async {
            captureSession.startRunning()
        }
    }

    private func handleScanned(_ value: String) {
        guard !hasScanned else { return }
        hasScanned = true
        UIImpactFeedbackGenerator(style: .medium).impactOccurred()
        stopCaptureSession()
        onScanned?(value)
    }

    private func stopCaptureSession() {
        let captureSession = session
        DispatchQueue.global(qos: .userInitiated).async {
            if captureSession.isRunning {
                captureSession.stopRunning()
            }
        }
    }
}
