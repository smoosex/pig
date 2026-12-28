# 外部 Agent（External CLI Agents）

Pig 支持在项目工作区内直接接入本地已安装的外部 CLI 编程 Agent（内置支持 Antigravity `agy`、OpenAI Codex `codex` 与 Anthropic Claude Code `claude`），提供默认 **GUI 模式** 与原生 **终端模式** 之间的无损切换，并与 Pig 内置 Pi SDK 会话彻底隔离。

## 目录与分层

| 位置 | 职责 |
| --- | --- |
| `src/shared/external-agents.ts` | 跨进程 DTO、能力声明（`ExternalAgentCapabilities`）、通用 `configOptions`、分页窗口（`ExternalAgentTurnPage`）、事件流与 `ExternalAgentsApi` 契约 |
| `src/shared/external-agents-reducer.ts` | 主进程与渲染进程共用的纯 turn 归约、摘要与尾部对账逻辑 |
| `src/shared/tab-ids.ts` | 外部会话标签 ID 规范：`ext:<provider>:<externalSessionId>` |
| `src/main/external-agents/types.ts` | Provider 与 Transport 抽象接口 |
| `src/main/external-agents/binary.ts` | 跳过第三方包装脚本（如 `.super.engineering/bin`）解析真实 CLI 路径、`mtime+size` 版本缓存、干净子进程环境与 Windows `.cmd`/`.bat` 的 BatBadBut 安全命令封装 |
| `src/main/external-agents/settings.ts` | `$PIG_DIR/settings.json` 下 `externalAgents` 命名空间的并发安全读写 |
| `src/main/external-agents/snapshots.ts` | `$PIG_DIR/external-agents/snapshots/` 下 Pig 自有轻量 UI 快照（分层截断超大工具输出/Diff、保留最近 30 轮与 `remoteUpdatedAt`） |
| `src/main/external-agents/provider-cache.ts` | `$PIG_DIR/external-agents/provider-cache.json` 缓存各 provider 最近观测到的 `model` / `thought_level` 选项，供设置页与 Bot 按需读取 |
| `src/main/external-agents/transports/` | 可复用协议与 PTY 层：`jsonrpc-stdio.ts`（JSON-RPC 2.0 NDJSON）、`acp-daemon.ts`（单进程多会话常驻复用与空闲预热）、`acp-session.ts`（标准 ACP 驱动、`session/resume` 快速恢复与主进程尾部分页）、`codex-session.ts`（官方 `codex app-server --stdio` JSON-RPC 2.0 驱动与常驻复用池）、`claude-session.ts`（官方 Claude Code `stream-json` 双向控制协议驱动）、`terminal-bridge.ts`（独立 `history: null` PTY 桥） |
| `src/main/external-agents/providers/<id>/` | 具体 CLI 适配器（`providers/agy/`、`providers/codex/`、`providers/claude/`，其中 `claude/history.ts` 仅只读扫描 `~/.claude/projects/` 会话 JSONL 用于历史列表与终端回放，绝不触碰凭据/token 文件） |
| `src/main/external-agents/registry.ts` | Provider 统一注册表 |
| `src/main/external-agents/host.ts` | 窗口归属校验、GUI ↔ 终端互斥切换、登录终端、内置浏览器/终端工具槽绑定与本地确认卡、Bot 托管钩子（事件/结算订阅、通知抑制、托管锁、`closeSessionsForCwd`）与关闭回收 |
| `src/main/external-agents/tool-bridge.ts` | 仅监听 `127.0.0.1` 随机端口的回环工具桥，物化 `$PIG_DIR/external-agents/runtime/` 下的 `pig-ctl` 专有命令与静态内置 `SKILL.md`，按会话签发独立 Bearer 令牌 |
| `src/main/ipc/external-agents.ts` | 校验 UI 主 frame 的 IPC 处理器与退出钩子 |
| `src/renderer/src/stores/external-agents.ts` | 独立于 Pi `runtime` 的外部会话状态、纯事件 reducer 与旁路 React 的 PTY 输出订阅 |
| `src/renderer/src/components/external-agents/` | 能力驱动的面板、Composer、xterm 视图，以及将外部事件投影给 Pig 唯一共享对话视口（`ConversationViewport` + `TurnView` + `TurnMinimap`）的纯函数适配器 `turn-adapter.ts` |
| `src/renderer/src/components/settings/ExternalAgentsPane.tsx` | `Settings → External Agents` 路径检测、自定义路径与默认模式设置 |

## 合规与隔离边界

- **只调用官方公开接口**：
  - `agy`：`agy acp`（ACP JSON-RPC 2.0 over stdio）、`agy --resume <id>`、`agy login`、`agy --version`、`agy usage --json`。
  - `codex`：`codex app-server --stdio`（官方 JSON-RPC 2.0 over stdio，复用 `jsonrpc-stdio.ts` 与常驻多路复用池，支持 `thread/start|resume|fork|list|read`、`model/list`、`skills/list`、`account/rateLimits/read`、命令/改文件/权限审批与 `developerInstructions` 注入）、`codex resume <id>`（0 轮空会话直接启动 `codex`）、`codex login`、`codex --version`；开启「跳过权限确认」时使用官方 `approvalPolicy: "never"` + `sandbox: "danger-full-access"` / `--dangerously-bypass-approvals-and-sandbox`。
  - `claude`：`claude -p --input-format stream-json --output-format stream-json --verbose --include-partial-messages --permission-prompt-tool stdio`（官方双向控制协议，支持 `initialize`、`set_model`、`apply_flag_settings` 实时改 `effortLevel`、`set_permission_mode`、`get_context_usage`、`get_usage`、`can_use_tool` 审批卡、`interrupt`、`--fork-session` 与 `--append-system-prompt` 注入）、`claude --resume <id>`（0 轮空会话传 `--session-id <id>`）、`claude auth login`、`claude --version`；开启「跳过权限确认」时使用官方 `--dangerously-skip-permissions`；历史列表与终端切回 GUI 回放通过只读扫描 `~/.claude/projects/` 会话 JSONL 实现。
- **禁止接触凭据与内部实现**：不读取/复制/代理任何第三方 CLI 的 OAuth token、凭据文件（如 `~/.claude/.credentials.json`、`~/.claude.json`、`~/.codex/auth.json`、`~/.gemini/`）和私有数据库；不传递调试或内部旗标；绝不静默附加跳过权限参数；不在系统 PATH 安装全局包装脚本。
- **环境净化与跨平台进程管理**：
  - 子进程统一通过 `sanitizedExternalEnv` 大小写不敏感地剔除 `PIG_DIR`、`PI_CODING_AGENT_DIR`、`ELECTRON_RUN_AS_NODE`、`CLAUDECODE` 以及第三方包装器环境变量（`SC_*`、`SUPER_ENGINEERING_*`、`SUPERCONDUCTOR_*`），并在 Windows 上去重仅大小写不同的环境键（如 `Path`/`PATH`）。
  - Windows 上若外部 CLI 解析为 `.cmd`/`.bat` shim（如 npm 全局安装），stdio 子进程（`--version`、`usage --json`、`agy acp`）统一经 `prepareExternalCommand` 以 `cmd.exe /d /e:on /v:off /s /c` + `windowsVerbatimArguments: true` 与 BatBadBut 安全转义启动并隐藏控制台窗口（`windowsHide: true`）；PTY 视图经 `prepareExternalPtyCommand` 传递预转义命令行字符串并在 `pty-host-worker.ts` 退出时调用无参 `pty.kill()` 避免 `node-pty` 在 Windows 抛异常；ACP 守护进程关闭时通过 `taskkill /T /F` 整树回收子进程。点击设置页「重新检测」时会先刷新系统 `PATH`（Windows 读取注册表 Machine+User `Path` 并展开 `%VAR%`，macOS/Linux 重探登录 Shell），无需重启 Pig 即可识别运行期间新安装的 CLI。工作区与工作区外文档路径比对对 Windows 盘符路径做大小写不敏感归一化。
- **与 Pi 运行时隔离**：
  - 外部 Agent 标签复用 Pig 共享的 Tiptap 输入内核（`useComposerEditor` + `useFileMentions` + `useComposerImages` + `useSlashCommands` + `ComposerSurface`，获得一致的全区域点击聚焦、`composer.focus` 快捷键、行内 `@file` 与技能芯片、开启内置工具时的 `@[browser:]`/`@[terminal:]` 标签提及、超长粘贴折叠、工作区/外部 OS 文件与图片拖拽及标签页草稿持久化）以及原生审批卡（`ApprovalCardView`，审批期间以 `hidden` 原位替换输入框保留草稿、支持数字键/方向键/`Esc` 与 600ms 防误触、按队列逐条展示且不提供 ACP 不支持的拒绝理由输入），但隔离所有 Pi 专属运行时控件与语义（不挂载 Pi 权限模式、沙箱、`SessionTree`、OM 记忆、Bash 模式、Pi 斜杠命令或 `@[issue:]` 提及）；底栏仅按能力呈现该 Agent 自身下发的 `configOptions`、斜杠命令/技能与上下文用量。
  - 外部 Agent 的 PTY 通过独立 `ExternalTerminalBridge` 启动并传入 `history: null`，不写入普通终端历史，也不向 Pi 的 `terminal_*` 工具暴露。
  - 外部 Agent 的登录态、模型配额、MCP/技能与权限沙箱均由该 CLI 自身管理，不继承也不承诺 Pig 的权限沙箱边界。

## 生命周期与模式切换

1. **会话创建、常驻预热与 CLI 热升级**：
   - 主进程在导入用户 Shell `PATH` 后即读取已打开的外部 Agent 标签，按实际使用的 `(provider, skipPermissions)` 后台预热常驻 ACP 守护进程（`AcpDaemonPool` 单进程多路复用，在途 `warm` / `session/list` 请求自动去重复用），将 `agy` ~2.5 秒的运行时冷启动税与主进程启动、渲染进程加载及工作区扫描完全重叠；启动后也会在空闲期补充预热已安装 provider。
   - 每个 `AcpDaemon` 记录启动时的二进制指纹（`ino + mtimeMs + size`）：当用户更新 CLI 二进制或修改自定义路径后，新会话/重连立即拉起新版守护进程，旧守护进程进入 `draining` 状态——正在运行的旧会话不受干扰，所有旧会话关闭（或原本即空闲，或在设置页点「重新检测」）后旧守护进程立即退出回收，避免新旧版本长期分裂或占锁。
   - 点击新建外部 Agent 会话时先乐观创建临时标签（不落盘），后台完成 `session/new` 拿到规范 `externalSessionId` 后原子替换（即使默认视图为终端模式也会先拿到规范 ID 再切入 `agy --resume <id>`），保证同一标签自始至终共享同一个外部会话 ID。
2. **互斥切换、快速恢复、运行中队列/插话与尾部分页**：
   - 同一 `tabId` 任一时刻只允许 GUI（ACP）或终端（PTY）之一持有会话；执行中（`state === 'running'`）禁止切换模式。关闭单个 GUI 会话仅发送 `session/close`，保持常驻 ACP 守护进程热态。
   - 冷打开或重启恢复有本地快照的会话时，`prepareRestoredTabs` 预水合快照并立即在后台对首屏可见 GUI 标签触发 `ensureConnected`；连接未完成期间输入框保持可编辑与可发送（配置/模型切换待连上后解锁），期间提交的消息进入主进程队列并在附着成功后立刻发出（支持随时取消）。若远端 `session/list` 的 `updatedAt` 与快照 `remoteUpdatedAt` 一致且服务端支持标准 ACP `session/resume`，直接跳过历史回放秒连可用，仅在用户上滚超出快照尾部时由 `getTurnWindow` 惰性触发一次 `session/load`。
   - **首响应看门狗与僵死自愈**：`session/prompt` 不设固定总超时（避免误杀长工具执行或等待人工审批），但启用 **90 秒首响应看门狗**——收到任意首条 `session/update` 或权限请求后立即解除；若 90 秒零响应零工具调用，先发 `session/cancel`，正常退出后自动静默重试最多 1 次，若 5 秒内连 `session/cancel` 都不响应则直接回收僵死专属进程并报错。
   - **Follow-up 与打断式 Steer**：由于 `agy` 公开 ACP 仅提供 `session/prompt` 与 `session/cancel`（无原生 mid-turn steering RPC），主进程 `ExternalAgentHost` 为每个 GUI 会话维护权威的 `steeringQueue` / `followUpQueue` 并复用原生 `QueuedMessagesBar` + `SteerHint`。运行中按 Enter 入队 Follow-up（支持删除、编辑还原原草稿与芯片、以及当前轮正常结束后自动连续接力）；按 Tab 或点击队列行插话会发送 `session/cancel` 中止当前轮并在结算后优先派发该插话；用户主动点击「停止」时暂停自动出队，保留队列供编辑/删除或后续手动发送。
   - 必须执行 `session/load`（首次打开历史会话或终端切回对话视图）时，主进程直接将回放流归约成 turns 缓存在内存，首包仅通过 IPC 推送尾部 20 轮与轻量 minimap 摘要（与 Pig 原生 `turnStart` / `loadOlderTurns` 一致），上滚再按页取更早轮次；终端退场使用 `SIGTERM` 并与 ACP 握手并行，渲染层以 Stale-While-Revalidate + `reconcileReplayedTurns` 尾部对账避免闪烁。
3. **持久化与清理**：打开的外部 Agent 标签以 `kind: 'external-agent'` 随 `open-project-sessions.json` 持久化（仅记录 `provider`、`externalSessionId`、`cwd`、`title`、`mode` 及显式开启的 `skipPermissions`；乐观创建中的临时标签不落盘），重启后按需惰性连接；关闭标签、重载窗口或退出应用时由 main 主动回收会话、常驻 ACP 守护进程与 PTY。
4. **认证引导**：若 ACP 返回认证错误，面板直接展示「在终端中登录」入口，在标签内运行官方登录命令（如 `agy login`），完成后点击重试即可恢复。
5. **工作区外计划与文档（`external-doc` 标签）**：
   - 仅从标准 ACP 写/改文件工具调用（`locations`、`diff`、`rawInput`）与助手回复里的 `file://` / 绝对路径 Markdown 链接中提取工作区外文本/文档路径，绝不主动扫描 `~/.gemini/antigravity-cli/` 或其他 provider 内部目录。
   - 主进程为每个会话维护独立的只读/可写路径白名单（`allowedArtifacts`），并校验窗口归属、敏感目录/文件名黑名单（`.system_generated`、`.ssh`、密钥与数据库等）、符号链接拒绝（`O_NOFOLLOW` / `lstat`）及 2 MB 体积上限。
   - 点击会话回复中的计划/文档链接，会以 `kind: 'external-doc'` 标签打开可预览、可切源码编辑保存（带 `mtime+size` 冲突检测、原子落盘与按需单文件磁盘监听自动刷新）且支持与对话分屏对照的工作区标签；所属外部 Agent 标签关闭时同步回收监听并关闭关联标签。
6. **回复书签**：
   - GUI 模式下每条已落定的回复通过 `turn-adapter.ts` 分配规范绝对轮次 ID（`turn-<turnIndex + 1>`），复用 Pig 的回复书签按钮、高亮框与 `$PIG_DIR/bookmarks.json`（`kind: 'external-agent'`），而不暴露 Pi 专属的重试/Fork 操作；点击顶部书签菜单会以 GUI 模式打开/激活目标标签并经由现有 `ConversationViewport` 向上分页跳转。
   - 终端模式不支持书签：主进程拒绝在终端模式下添加/定位书签；顶部书签菜单中指向当前处于终端模式标签的书签项不可点击，悬停时提示「终端模式不支持书签」，但保留移除按钮。
7. **桌面通知**：
   - GUI 模式复用 Pig 全局「回复完成通知」与「权限请求通知」开关及可见性机制（`visibleNotificationSessions` 与 `openNotifiedSession` 均包含 `external-agent` 标签）：整串回复/排队真正完成且非手动停止或打断时发送完成通知；ACP 发起权限请求且标签不在眼前时发送仅含「拒绝」操作的系统通知，点击通知聚焦并切到对应外部标签，会话关闭、异常退出或切入终端模式时同步清理未决通知。
   - 终端模式仅传输 PTY 字节流，不解析完成边界，不触发完成或权限桌面通知。
8. **任意轮次分叉（Fork）**：
   - 若 provider 声明 `capabilities.fork` 且 ACP 守护进程支持 `sessionCapabilities.fork`，GUI 模式下每条已落定回复的 `…` 菜单提供与原生一致的「创建分支（Create fork）」入口：
     - 选中更早的历史轮次时，提取该轮最后一条带 `messageId` 的思考/文本块（若当前为截断的 `session/resume` 快照，按需先执行一次 `session/load` 补齐 `messageId`），通过标准 ACP `session/fork` 附带 `_meta.jetbrains.air.fork.messageId` 从该轮之后精准分叉；
     - 选中最后一条回复时直接调用 `session/fork`（无 `_meta`），覆盖所有支持尾部 Fork 的 ACP 服务端；
     - 新分叉会话直接复用常驻守护进程打开为独立标签并继承模型/思考强度与跳过权限设置，同时按 `turnIndex` 裁剪历史轮次与工作区外文档白名单。
   - 注：`agy` 的 `/rewind`（含文件快照回滚）仅在交互式 TUI 终端模式可用，当前 `agy acp` 协议未开放 rewind RPC。
9. **Bot 托管执行对接**：
   - `ExternalAgentHost` 通过 `src/main/external-agents/lifecycle.ts` 暴露零 Electron 依赖的单例查找，并提供 `createManagedSession` / `resumeManagedSession` / `sendManagedPrompt` / `cancelManagedTurn` / `replyManagedPermission` / `subscribeSession` / `subscribeRunSettled` / `setSessionGate` 与 `closeSessionsForCwd`，供 Bot（见 [Bot](bot.md)）在后台仅以 GUI（ACP）模式指派任务。
   - `dispatchPrompt` 仅在队列全部 drain 完或真实取消/失败后发出 `run-settled`，内部 steer 切换不误触发任务结算；`openSession` 命中活跃托管会话时附带 `pendingPermissions` 同步水合审批卡；worktree 清理与项目移出同步回收对应目录的外部会话。
10. **内置浏览器与终端接入（`pig-ctl` 专用命令 + 内置技能）**：
    - `ExternalAgentToolBridge` 懒启动于 `127.0.0.1:0`（校验 `Host` 头防 DNS rebinding），与 Pi 扩展共享 `browser/tools-spec.ts` 与 `terminal/tools-spec.ts` 单一工具定义源，仅在 `$PIG_DIR/external-agents/runtime/` 下物化专有 `pig-ctl` CLI 与静态 `skills/pig-{browser,terminal}/SKILL.md`（绝不写全局 `PATH`、绝不装第三方包装脚本、也绝不往 `~/.gemini/` 或 `~/.agents/skills/` 写任何文件）。
    - 为隔离每个外部会话的环境变量凭证（`PIG_TOOL_URL` / `PIG_TOOL_TOKEN` + 子进程私有 `PATH` 前缀）且保持冷启动速度，`AcpDaemonPool` 对开启内置工具的 GUI 会话维护 1 个预热空闲进程（`warmStandby` / `claimDedicated`），认领后延迟绑定 `tabId` 并在后台补热；终端模式（PTY）本身一会话一进程，直接注入同一套 `pig-ctl` 环境。GUI 模式下通过 `systemPrompt.append` 指向静态 `SKILL.md` 路径，避免外部 Agent 另启独立浏览器。
    - `browser_screenshot` 将 PNG 临时落盘在 `$PIG_DIR/external-agents/runtime/screenshots/`（权限 `0600`）并返回路径供外部 Agent 用自带读图工具查看；会话关闭、退出或撤销令牌时自动中止在途调用、清理临时截图并释放浏览器/终端控制租约；GUI 回合结束触发 `onAgentEnd`。
    - 浏览器/终端控制条的「接管」「交还给 Agent」「停止」均原生适配 `ext:<provider>:<id>` 会话；主窗口外部标签与 Bot 托管外部任务均可操作其所属工作区的内置浏览器和当前窗口可见终端。
    - **安全边界**：普通命令执行遵循外部 CLI 自身审批（或用户显式开启的 `--dangerously-skip-permissions`），主进程不弹重复的 Pi 终端确认弹窗，但始终强制 worktree 隔离、用户接管硬停以及 `terminal_close` 仅允许关闭本会话创建的终端；**`browser_upload` 仅在 GUI 模式可用，且始终强制走 Pig 本地确认卡**（通过 `ExternalAgentHost.requestLocalApproval` 展示真实解析路径、文件体积与敏感路径 `⚠` 标记），即使开启 `skip-permissions` 也绝不静默放行。

## 扩展新 Provider

新增外部 Agent（如 `codex`、`claude`）时：
1. 在 `src/shared/external-agents.ts` 的 `EXTERNAL_AGENT_PROVIDERS` 添加 ID，并在 `ExternalAgentIcon.tsx` 补充对应单色图标。
2. 在 `src/main/external-agents/providers/<id>/` 实现 `ExternalAgentProvider`（若支持 ACP 直接调用 `transports/acp-session.ts` 的 `createAcpProvider`，否则在 `transports/` 新增协议驱动）并注册到 `registry.ts`。
3. 渲染层无需按 provider 写条件分支：UI 根据 `capabilities` 与下发的 `configOptions` 自动呈现控件，并通过 `turn-adapter.ts` 直接复用 Pig 原生 `TurnView`（思考过程、工具摘要、Diff 与气泡完全一致）。
