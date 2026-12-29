# 移动端远程访问与 iOS 客户端（Remote Gateway + SwiftUI）

修改 `src/shared/remote-protocol.ts`、`src/shared/remote-crypto.ts`、`src/main/remote/`、`src/main/ipc/remote.ts` 或 `apps/ios/` 前阅读。Bot 业务规则见 [Bot](bot.md)，权限边界见 [权限](permissions.md)。

## 架构定位与演进阶段

Pig 手机端是**连向电脑端 Pig 主机的远程伴侣客户端**，不把本地代码仓库、Git worktree、外部 CLI 或 Pi runtime 搬到手机。

- **Phase 1（当前，最小闭环）**：桌面端 Electron 主进程内嵌 `Remote Gateway`（HTTP + RFC 6455 WebSocket + macOS Bonjour `_pig-remote._tcp`），支持局域网直连、Tailscale 及自定义地址；iOS 原生 SwiftUI（iOS 17+，位于 `apps/ios/`）聚焦 **扫码配对 + Bot 实时对话 + 活跃任务查看/停止 + 镜像权限审批 + 轻量模型切换 + TestFlight 离线演示模式**。
- **Phase 2（外测演进）**：极薄零知识 Cloud Relay（WebSocket 密文房间转发）+ APNs 锁屏推送 + 灵动岛 Live Activities，沿用 Phase 1 同一套端到端加密信封与 `remote/v1` 协议，两端业务层零重写。
- **Phase 3（扩展能力）**：项目会话查看/续聊、文件 Diff 审查、看板。

## 数据落盘与安全红线

```text
$PIG_DIR/remote/
├── state.json    # 0600，hostId、enabled、keepAwake、port、hostPubKey/hostPrivKey（原子写入）
└── devices.json  # 0600，已配对设备列表（deviceId、deviceName、platform、clientPubKey、pairedAt、lastSeenAt）
```

- 持久化沿用 `writeFileAtomic`，遇坏 JSON 或 IO 错误直接报错，绝不用默认值覆盖。
- **默认关闭**：首次启动默认 `enabled: false`，仅用户手动开启时才监听端口与广播 Bonjour。
- **一次性配对**：配对码 `pairId` + 32 字节随机 `pairSecret` 有效期 5 分钟，验证通过或刷新/关闭时立即作废，不可重复使用。
- **端到端加密（E2EE）**：不依赖自签 TLS 证书，在应用层使用 `node:crypto` ↔ Apple `CryptoKit` 原生原语：
  - 身份密钥：静态 **X25519**（32 字节 raw key）。
  - 双向认证 + 前向保密：每次连接生成临时 X25519 密钥对和 16 字节随机 nonce，合并 `dhStatic || dhEphemeral` 经 **HKDF-SHA256** 派生独立方向的 `c2sKey`、`s2cKey` 与 `mediaKey`。
  - 消息帧加密：**AES-256-GCM**，12 字节确定性 nonce（4 字节方向标识 `C2S\0` / `S2C\0` + 8 字节大端单调递增 `seq`），AAD 绑定协议版本、方向和序号；严格校验 `seq > lastSeenSeq` 防重放。
  - 媒体附件：经 `GET /v1/media/:mediaId` 下载（仅放行当前 Bot 时间线显式注册的媒体 ID，绝不接受客户端任意路径），Header 鉴权使用每连接随机 `sessionToken`，响应体以 `mediaKey` 加密（`12B nonce || ciphertext || 16B tag`）。
- **审批单次消费**：远端审批 Pi 请求仅经 `replyPendingApproval` 操作 `approval === true` 且属于 Bot 镜像审批清单的待决请求，与桌面端和原生通知原子竞争、单次消费；吊销设备立即断开其活跃连接并拒绝后续 `auth_init`。

## 配对二维码格式

URI 形式：`pig://pair?d=<base64url(JSON)>`

```json
{
  "v": 1,
  "hostId": "uuid",
  "hostName": "MacBook Pro",
  "hostPubKey": "<base64url 32B X25519>",
  "endpoints": ["ws://192.168.1.8:19421", "ws://100.64.0.2:19421"],
  "relay": "wss://...",
  "pairId": "hex",
  "pairSecret": "<base64url 32B>",
  "expiresAt": 1798530000000
}
```

`pairSecret` 仅出现在桌面屏幕二维码和扫描手机端，未来接入 Relay 时同样绝不发给中继服务器。

## `remote/v1` 协议边界

桌面端不裸露 `window.api`；`src/shared/remote-protocol.ts` 定义精简、版本化的移动端契约，并与 `apps/ios/PigCore/Sources/PigProtocol/` 保持 1:1 映射。

- **加密信封内 RPC 方法**：
  - `bot.getSnapshot` / `bot.getTimelinePage`
  - `bot.sendMessage` / `bot.toggleReaction` / `bot.abort` / `bot.retryLast`
  - `bot.stopTask`
  - `bot.replyApproval`（统一处理 `pi` 与 `external` 两种来源）
  - `bot.listModels` / `bot.setModel` / `bot.setThinking`
- **加密信封内推送事件**：`bot_event`（带递增 `seq`；断线重连后前端自动拉取 `bot.getSnapshot` 对账）与 `host_status`。

## iOS 工程与 TestFlight 约定

- `apps/ios/PigCore/` 为纯 Swift 6 Package（iOS 17+ / macOS 14+），包含 `PigProtocol`、`PigCrypto`、`PigTransport`、`PigStore` 与跨平台加密黄金向量单元测试，可在 macOS 上直接执行 `swift test --package-path apps/ios/PigCore`。
- `apps/ios/PigApp/` 为 iOS SwiftUI 应用壳，通过 `apps/ios/Pig.xcodeproj` 链接本地 `PigCore`。
- `Info.plist` 声明 `NSLocalNetworkUsageDescription`、`NSBonjourServices`（`_pig-remote._tcp`）、`NSCameraUsageDescription` 与 `NSAllowsLocalNetworking = true`（不开启全局 `NSAllowsArbitraryLoads`）。
- 配对页内置离线「体验演示模式（Demo）」，便于 TestFlight 外测 Apple Beta Review 在无桌面主机环境下完整验证交互。
- **App Store Connect 出口合规提示**：本应用在应用层使用 `CryptoKit` 标准加密（X25519 + AES-256-GCM）保护远程控制通道，提交 TestFlight 时需按 Apple App Store Connect 指引如实申报标准加密用途，不硬编码豁免声明绕过审查。
