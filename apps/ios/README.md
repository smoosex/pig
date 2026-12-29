# Pig iOS (SwiftUI, iOS 17+)

Native SwiftUI companion app for Pig Desktop (`remote/v1`).

## 目录结构

- `PigCore/`: 本地 Swift 6 Package（`PigProtocol` / `PigCrypto` / `PigTransport` / `PigStore`），支持在 macOS 直接运行 `swift test --package-path apps/ios/PigCore`。
- `PigApp/`: iOS 17+ SwiftUI 应用壳（扫码配对、Bot 实时对话、活跃任务条、镜像审批卡、模型切换、离线演示模式）。
- `Pig.xcodeproj`: Xcode 工程，直接链接本地 `PigCore`。

## 本地测试与构建

```bash
# 运行 Swift 单元测试（含与 Node crypto.ts 字节级对齐的黄金加密向量）
swift test --package-path apps/ios/PigCore

# 编译 iOS Simulator 版本验证
xcodebuild -project apps/ios/Pig.xcodeproj -scheme Pig -sdk iphonesimulator -destination 'generic/platform=iOS Simulator' CODE_SIGNING_ALLOWED=NO build
```

## 真机运行与 TestFlight 发布步骤

1. 用 Xcode 打开 `apps/ios/Pig.xcodeproj`。
2. 选中 `Pig` target → **Signing & Capabilities**：
   - 选择你的 Apple Developer Team。
   - 将 `Bundle Identifier` 改为你账号下的唯一 ID（默认 `dev.pig.ios`）。
3. 在 `PigApp/Assets.xcassets/AppIcon.appiconset` 中放入 1024×1024 PNG 应用图标（TestFlight 归档上传必需）。
4. **Product → Archive → Distribute App → TestFlight & App Store**。
5. 提交 TestFlight 外测（External Testing）时：
   - 出口合规：应用在通信层使用 Apple `CryptoKit` 标准加密（X25519 + AES-256-GCM），按 App Store Connect 指引如实申报。
   - 审核备注：提示审核员可在首页底部点击 **Try Offline Demo Mode** 完整体验 Bot 对话、任务进度与权限审批流。
