# Bot 编排与页面交互

修改 `src/main/bot/`、`src/shared/bot.ts`、`src/renderer/src/components/bot/` 或 `src/renderer/src/stores/bot.ts` 前阅读。跨组件材质与原生网页遮挡规则遵守 [UI 规范](ui-conventions.md) 和 [浏览器](browser.md)。

## 核心边界与持久化

用户只与唯一 Bot 对话；后台执行复用普通项目 Session、权限委派与 Worktree 能力，不另起平行 Agent 引擎、多 Bot 人格或群聊。Bot 始终以第一人称单一主体沟通（禁止“让后台去…”等传声筒口吻，也不虚报未完成的改动与验证）。

```text
$PIG_DIR/bot/
├── state.json            # 0600，主会话引用、avatar、独立模型/思考、delegateModel/Thinking、lastSurface（原子写入）
├── sessions/             # Bot 主会话 JSONL（与 state.sessionId 绑定，重启续接上下文与权限）
├── tasks.json            # 0600，BotTask 与 BotRun 账本（原子写入，含 schema version）
├── timeline.jsonl        # 0600，单时间线用户可见记录（含 replyTo 引用元数据）
├── reactions.json        # 0600，按消息 ID 索引的双向精选 Emoji 回应（避免重写 timeline.jsonl）
└── notices.jsonl         # 0600，待投递 / 已投递的宿主 Notice 队列
```

所有持久化沿用 `writeFileAtomic`，遇解析或 I/O 错误直接报错，不以默认值覆盖坏数据。

- **单时间线与启动落点**：Bot 维护唯一一条常驻时间线（无多会话列表、无新建或重置上下文入口，长历史交由 OM 与自动压缩承接）；`lastSurface: 'workspace' | 'bot'` 记住上次视图（首次升级默认 `'workspace'`），重启直达对应视图且不播放进场扩散动画。
- **先匹配话题，再建项目**：Bot 优先根据引用和对话确定任务，不明确时查询账本；新建目录前先查 `bot_list_projects`（含未加入侧栏的托管目录及每个项目最近 6 个任务）。同话题的确认、修订和重试走 `bot_followup_task`；不同任务但项目相关时用已有 `projectCwd`。由模型判断语义，不自动迁移目录或拼接旧会话。
- **续派和改口**：空闲任务新建 Run，复用最近一次有会话的 Session 和原工作区；已关闭时按目录、ID 和 JSONL 文件头验证后打开。已接管、已清理、原会话丢失或身份不符时不另建会话。`bot_followup_task` 默认向运行中的原 Run 插话（仅表示入队，不保证已消费），`delivery: steer` 限运行中；`delivery: interrupt` 经原停止流程结算后在同会话续发，已执行的操作不会回滚。等待审批时不能用插话代替审批，单纯停止用 `bot_stop_task`。
- **实体与代际保护**：`BotTask`（`starting | running | blocked_approval | completed | failed | stopped | taken_over | interrupted`、`workspace`、`latestReceipt`、`delivery`）与 `BotRun`（含 `stopOrigin`）拆开记账；重试／续派建新 Run，旧 Run 迟到回调不得覆盖新状态。应用异常重启后仅将活跃态标为 `interrupted`，不改写已终结记录；只读任务回执不采集共享仓库既有未提交变更。
- **执行与送达解耦**：后台 Run 结束先原子落盘 `latestReceipt` 再入队终结 Notice（由 `bot_stop_task` 本次发起并直接返回终结回执的除外）；Bot 本轮模型失败时保留结果与 `delivery.state = pending/failed`，允许补发但绝不重跑后台任务。

## Worktree 隔离、停止与接管

- **隔离策略**：
  - Git 项目写任务默认自动创建 Bot 专属 worktree（基于当前 `HEAD`），原目录不动且完成后不自动合并、不自动删除；不静默复制原目录未提交改动，依赖本地改动须先向用户确认。
  - 用户显式要求修改主目录时可传 `inPlace: true` 原位运行写任务（同 `projectCwd` 原位写加互斥锁），后续 `bot_followup_task` 沿用原位目录，其他独立写任务仍恢复默认 worktree。
  - Git 项目只读任务直接只读分析，不建 worktree；非 Git 目录写任务需确认共用目录并按 `cwd` 串行互斥。
  - `newProject: { folderName }` 在 `~/pig_projects/<folderName>` 异步预留并 `git init`，首次及续派任务直接在主目录 `main` 原位写，默认不自动加入左侧项目栏（任务卡提供「添加项目并查看」按需入列）。Bot 添加、接管或跳转时，未分配的项目归默认空间，已有归属不变；打开后随项目切换空间。
- **统一命名**（`src/main/worktrees.ts` 跳过 `naming: 'pending'` 与 `nameOnFirstPrompt`）：
  - 分支：`bot/<slug>-<shortId>`（slug 小写 ASCII/连字符 ≤32 字符，空值回退 `task`；`shortId` 为 `taskId` 前 6 位十六进制；总长 ≤80，冲突追加 `-2`…）。
  - 目录：`$PIG_DIR/worktrees/<projectStorageDir>/bot-<shortId>`；`.state.json` 记录 `owner: { kind: 'bot', taskId }`。
- **查看 / 停止 / 接管分离**：
  - 切入 worktree Session 查看或审批不改变归属；停止统一经宿主停止协调入口记录最先接受的 `stopOrigin`（`'user' | 'bot' | 'takeover' | 'project_removed' | 'session_closed' | 'app_shutdown'`），同步作废预检、中止主会话及子 agent、清理挂起后台进程组并保留现场文件，不自动回滚。
  - 用户手动停止触发 `task_stopped_by_user`（附禁止自动续跑协议，静默留存供下一轮用户对话知情）；运行中点击「停止并接管」停稳后移除托管覆盖层并切回该 Session 自身通知与输入，空闲时用户在 Session 内发新消息自动解除托管回传。

## `send_message`、工具权限与调度

### Bot 主会话与托管覆盖层

- **Bot 主会话**（`$PIG_DIR/bot/workspace`，`isolatedWorkspace: true` 屏蔽祖先仓库 `AGENTS.md` 与项目 Skills）：
  - **`send_message` 为唯一用户可见出口**（支持 `type: 'text' | 'delivery' | 'attachment'` 与可选 `reactToUser`），普通 assistant 文本视为内部思考不渲染气泡；另提供 `react_message` 允许寒暄收尾时仅贴表情结轮（任务汇报轮仍强制要求 `send_message`）。
  - **三层防漏**：① `promptSnippet/promptGuidelines` + `context_with_system` 收口为唯一动态 `[Style reminder: ...]`（不写 JSONL）；② 整轮零 `send_message` 时宿主注入内部纠偏提醒最多补调 1 次；③ 仍零输出或模型报错时，用户对话落明确系统兜底提示卡，后台终结 Notice 落轻量系统交付卡并置 `delivery.state = 'fallback'`，绝不把内部草稿伪装成气泡或重跑后台任务。
  - **专属编排工具**：`bot_list_executors`（查询默认执行器、已安装外部 CLI Agent 及缓存模型/思考强度）、`bot_list_projects`、`bot_open_project`（仅注册已有目录）、`bot_request_move_project`（非阻塞唤起 `MoveProjectDialog`）、`bot_start_task`（`<50ms` Fast Ack 异步秒返，建 worktree 与启动 Session 全部移出同步工具调用，支持可选 `executor` / `externalModel` / `externalThoughtLevel`）、`bot_list_tasks` / `bot_get_task`、`bot_inspect_task`（仅实时读取受托管活跃 Run，终结/接管只读账本回执）、`bot_stop_task`、`bot_followup_task`、`bot_cleanup_worktree`。
  - **工具裁剪**：保留单文件 `read`、`pig-persona`（含 `persona_soul`/`persona_user`）、`memory_*`、OM `recall`、`web`、`settings`、`kanban`、`widgets`、`tool_search`/`codemode`；双重拦截禁用 `edit`/`write`/`bash`/`powershell`/`grep`/`find`/`ls` 及 `subagents`/`terminal`/`processes`/`browser`/`review`。
- **后台托管执行（Managed Overlay）**：
  - 经 `botManagedFeatureIds(overlay)` 按固定内置清单加载，一律排除 `send_message`/`bot_*`/`settings`/`widgets`/`pig-persona`/OM/文件记忆写工具/`review`/`terminal`。
  - `mode: 'read'` 锁死 `read-only` 并隐藏 `edit`/`write`/`processes`/`browser`；`mode: 'write'` 保留读写、进程、子 agent、Web、看板与 MCP，`browser` 仅在显式声明 `capabilities.browser: true` 时启用且默认后台标签；Run 结束或停止时回收该 Run 挂起的 `processes` 进程组。

### 权限上限、审批矩阵与模型分工

- **权限上限**：Bot 主会话权限独立存 `session-permissions/<botSessionId>.json`，启动时固定为 `full-access`（界面不提供切换按钮；底层仍保留上限与审批矩阵校验，若被外部覆写为 `default` 时沙箱仅放行 Bot 专用目录，不放开整个 `$PIG_DIR`）。后台 `read` 任务锁死 `read-only`；`write` 任务以派活时刻 Bot 权限为上限，绝不提权。
  - `full-access`：已打开 Git 项目默认 worktree、`inPlace`、`bot_open_project`、`newProject`、干净已合并 worktree 清理均免弹审批；**非 Git 写任务确认共用目录**；**脏或未合并 worktree 的 `bot_cleanup_worktree` 即使 `full-access` 仍强制弹确认卡**。
  - `default`：已打开 Git 项目默认 worktree 免弹派活审批（后台受沙箱与越界审批约束）；`inPlace`、`newProject`、非 Git 写、`bot_open_project`、worktree 清理均弹审批确认。
  - `read-only`：拒绝一切写派活、注册与清理；`bot_request_move_project` 仅唤起前端确认弹窗，三态均允许。
- **模型与执行器优先级**：Bot 主会话模型独立在 `BotComposer` 底部切换；后台执行器优先级为 **单次 `executor` > Bot 设置页「默认任务执行器」（`state.json` 的 `delegateExecutor`，缺省 `'pi'`）**。Pi 后端模型优先级为 **单次 `modelOverride`/`thinkingOverride` > Bot 设置页「默认执行模型」（`delegateModel`/`delegateThinkingLevel`）> Pig 全局默认**（单次仅覆写模型时不沿用旧默认模型的思考强度）；外部 Agent 后端模型优先级为 **单次 `externalModel`/`externalThoughtLevel` > `state.json` 的 `delegateExternal[provider]` > 该 CLI 自身默认**。
- **外部 CLI Agent 托管执行（`src/main/bot/external-backend.ts`）**：
  - 复用同一 `BotTask / BotRun` 账本、worktree 隔离、回执与 Notice/进度链路；仅允许支持结构化 GUI（ACP）协议的外部 provider（不支持 PTY 终端模式），任务创建后绑定 `task.executor`，续派禁止跨引擎切换。
  - **权限与安全边界**：外部 Agent 的认证、配额、MCP 与沙箱归外部 CLI 自身管理，不受 Pig 内置沙箱约束。Bot 为 `full-access` 时，读写任务统一遵循用户在 `Settings → External Agents` 为该 provider 显式开启的 `skipPermissions`（空闲续派也自动跟随最新设置，复用或无损跨守护进程迁移同一 `externalSessionId`），对 `mode: 'read'` 前置只读约束并在结算时对照启动前 `git status` 快照巡检意外文件改动如实汇报；用户明确要求为单任务切换免审批时，`bot_start_task` / `bot_followup_task` 支持 `externalSkipPermissions`（降权 `false` 直接生效，提权 `true` 始终强制弹确认卡，运行中或卡审批须走 `delivery="interrupt"` 先停稳再迁移）；Bot 为 `default` 时外部写任务需先弹确认卡且强制 `skipPermissions: false`；`read-only` 禁止写任务且强制 `skipPermissions: false`。
  - **审批、进度与接管**：ACP 权限请求以 `source: 'external'` 镜像到 Bot 页（复用 `ExternalAgentPermissionCard`）与 `BotPeekBubble`，双端共用同一 `requestId` 单次消费；ACP `tool-call`/`thought-chunk`/`text-chunk` 归类进 `BotProgressMonitor`；托管运行中抑制外部标签自身桌面通知并锁定用户直接输入/切终端，空闲时用户在外部标签发消息或切终端自动标记 `taken_over`；认证失败（`EXTERNAL_AUTH_REQUIRED`）在任务卡提供一键终端登录入口。Bot 对话仍维持第一人称单一主体口吻，UI 任务卡/胶囊以 `ExternalAgentIcon` 透明标示执行器。

### 无吊起调度、Notice 择机与进度陪伴

- **落流即收 + 抢占/steer（`BotDispatcher`）**：用户输入立即作为气泡落流并清空输入框，不渲染 `QueuedMessageRow`；不采用双模型快慢嘴。活跃轮追踪 `hasSideEffect`（调用 `send_message` 或任何有副作用工具即置 `true`）：`false` 时遇新消息直接 abort 未落地思考并合并上下文重跑；`true` 时以 `streamingBehavior: 'steer'` 无缝衔接。
- **Notice 分级与择机（`BotNoticeQueue` + `BotSpeakingTiming`）**：
  - 紧急级（`task_failed`/`task_start_failed`）：避开当前流式帧与 6s 活跃击键后立即放行。
  - 静默知情级（`task_blocked_approval`/`task_taken_over`/`task_stopped_by_user`）：不单独唤醒 LLM，随下轮用户消息注入背景态并消解。
  - 常规交付级（`task_completed`/`task_interrupted`/`task_stopped`）：直连等待态留 2.5s（仍有兄弟任务）或 250ms（全部落定）合并窗；热聊或输入框有草稿／6s 内击键时压入待汇报托盘（`queuedReportTaskIds`），由下轮用户消息顺嘴捎带或停聊满 15s 且无草稿时合并唤醒。
  - 多项目指代防串台：捎带 `<host_notice>` 严格隔离焦点；跨项目插播或多项目并提且用户未点名时注入消歧提醒。
- **双层进度陪伴（`BotProgressMonitor`）**：第一层纯内存归类工具与思考为安全阶段短语（仅暴露文件 basename，不泄漏原始命令/URL），实时推送 `task_progress_changed`；第二层仅在聚焦 Bot 页、无草稿无击键且安静等待时按阶梯退避（60s → +150s → +300s，每 Run 最多 3 次，实质新进展或单命令 ≥90s）触发瞬态口头汇报，不落盘 `notices.jsonl`、不挂任务卡/未读点/系统通知，用户发言或任务终结立即抢占中止。

## 页面布局、入口与转场

- **全局顶栏模式切换（`StageSwitcher` + `BotOrbButton`）**：工作区、看板与 Bot 三端顶栏左侧共享固定排布 `[工作区 · 看板 · Bot] | [当前模式左面板开关]`（单向切换，当前模式高亮且重复点击无效；`BotOrbButton` 始终位于三模式胶囊最右端并保持相同屏幕坐标）。胶囊复用 `TabBar` 的 Glass／Solid 轨道与激活态药丸样式；独立渲染 `BotOrbButton` 时保留 `24px` 透明水晶球包裹 `<BotAvatar size={16} />`，运行/思考态切 `working`、`prefers-reduced-motion` 或隐藏时暂停。状态优先级：`blocked_approval`（`warning` 柔光+微点）> `attention`（`destructive` 柔光+微点）> `running`（`working` 动效无角标）> `unread`（`--bot-orb-glow`+`primary` 微点）> `idle`。设置页「Bot」分区提供头像款式与默认执行模型配置。
- **非 Bot 页弹出气泡（`BotPeekBubble`）**：仅不在 Bot 页收到新 `send_message` 或审批阻塞时，经 Portal 锚定圆珠下方，固定 `w-76`、正文 `line-clamp-2` 严格截断、单气泡原地更新并显示 `+N 条未读`；普通消息 6s 自动收起（悬停/聚焦暂停），审批气泡不自动消失；Glass 下禁止 `backdrop-filter`，与原生浏览器区域相交时走 [浏览器](browser.md) 截帧交接协议。Bot 托管期间抑制受控 Session 自身完成通知：聚焦工作区弹 `BotPeekBubble`，窗口失焦或设置页遮挡时发系统通知直达 Bot 页。
- **舞台瞬切与保活**：工作区、看板与 Bot 三端切换直接瞬切（不做全屏 `clip-path`/`mask-image` 径向擦除动画），避免透明 Glass 双层全屏光栅化卡顿；原生浏览器监听 `[data-stage-overlay]` 先截帧隐藏、退出后恢复；非活动舞台以 `Activity` + `hidden`/`inert` 保活不卸载，`radial-reveal.ts` 仅保留舞台锚点（供 `BotPeekBubble` 定位）。
- **Bot 对话剧场（`BotPage`）**：
  - 极简顶栏左侧依次为共享模式胶囊 `[工作区 · 看板 · Bot]`、分隔线与圆形水珠任务抽屉触发器（`data-bot-tasks-trigger`，运行中沿外缘旋转细弧、待审批琥珀呼吸环），右侧为导出会话按钮（HTML/JSONL）。
  - 顶部 `BotLiveTaskBar` 仅在有活跃或待汇报任务时展开，居中对齐 `max-w-3xl`，按 `blocked_approval > running/starting > stopping` 最多显示 3 张胶囊（超出折叠 `+M 个任务`），提供实时阶段、跳转现场与精确停止。
  - 主体 `BotConversationStage` 复用工作区 `MessageScroller` 与 `--chat-edge-fade`，仅投影用户气泡（含 `BubbleReactions`、局部/整条引用与点击回跳）、Bot 流式/正式气泡（`Streamdown` 原地落盘 + 分类 `WaitLine` 状态行 + 图片/GIF 附件内联预览与正文去重、非图片附件芯片）、结构化任务卡（同任务仅最新引用展开完整卡，≥2 任务折叠汇总条）、统一 `show_widget` 对话内卡片（`kind: 'ui_card'`，支持沙箱 HTML 自由画布、原生内联选择表单与设置直达动作，不替换输入框）、真实镜像审批卡（与后台 Session 共用 `requestId`）与系统兜底卡。
  - `BotComposer` 复用 `ComposerSurface`/`ComposerControls`/`useComposerEditor`/`useComposerImages`（支持输入 `@` 提及项目与看板事项、引用预览条、长文本粘贴折叠、图片/文件拖入、合并式模型与底部思考强度阶梯条，不展示权限与 `@` 工具栏按钮，节流同步 `hasDraft`/`typing`）；Bot 页收到关闭标签快捷键时返回工作区。
  - 左侧按需浮动抽屉 `BotTaskDrawer`（与看板筛选抽屉共用 `SlideOverDrawer`，Glass 复用 `--glass-overlay-*` + `[data-overlay-clip]`，不用 `backdrop-filter`）分「需要处理 / 进行中 / 最近记录（最近 20 条）」，`Esc` 关闭。
- **工作区回连**：`WorktreeRow` 标示 `bot/` 分支与 `Bot` 微标；托管 Pi 会话与外部 Agent 托管标签（`ExternalAgentPane`）顶部均显示 `BotManagedBanner`（「返回 Bot / 停止 / 停止并接管」）。
- **快捷键**：`bot.toggle`（`⌘⇧B` / `Ctrl+Shift+B`）、`bot.toggleTasks`（`⌘⇧T` / `Ctrl+Shift+T`），均接入 [工作区快捷键](workspace.md)；Bot 页内无弹窗/抽屉且未编辑时 `Esc` 返回工作区。
