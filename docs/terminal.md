# 内置终端与 Agent 后台进程

修改 PTY worker、终端输入／历史、控制租约、Agent 终端工具、`src/main/processes/`、pig-process 或进程状态面板前阅读。

## 进程、环境、显示与快捷键

- 内置终端是与会话／浏览器同级的 `terminal:<uuid>` 标签，顶部 `+` 选「终端」创建，可分屏；项目内在当前 worktree 目录启动，无项目独立标签（cwd 为空）在 `$HOME` 启动，目录不存在直接报错。
- 不绑定 Pi session，标签跨重启恢复（见 [工作区恢复](workspace.md)），shell 进程不恢复。
- shell 跑在 main 懒启动的 `utilityProcess`（`src/main/terminal/pty-host-worker.ts`，构建为独立入口 `out/main/pty-host-worker.js`）里，node-pty 崩溃不影响 main；进程退出时各终端收到 `failed`，下一个终端重新拉起。
- main 的 `TerminalHost` 只持有终端→窗口归属，IPC 仅接受所属 UI 主 frame，宿主页面跨文档导航、renderer 退出或窗口关闭时统一 kill；关闭幂等，仍在启动中的 shell 也会被 kill（kill 消息排在 spawn 之后）。
- kill 先 SIGHUP，1 秒后对 shell 自身的进程组 SIGKILL；交互 shell 开启 job control 后每个任务另有进程组，忽略 SIGHUP 的任务会存活（与其他终端关闭窗口时的 nohup 语义一致）。
- shell 取 `shellCandidates()` 首个并加 `-l`（Windows 为 powershell）；环境以已导入登录 shell 环境的 `process.env` 为底，去掉启动终端的 `TERM*`/`COLORTERM`/各终端标识、`NO_COLOR`/`FORCE_COLOR`、`ELECTRON_RUN_AS_NODE` 和 **`PIG_DIR`**（否则在该终端里起的开发实例会共用安装版数据目录），固定 `TERM=xterm-256color`、`COLORTERM=truecolor`、`TERM_PROGRAM=Pig`，无任何 locale 时补 `LANG=en_US.UTF-8`。
- 输出在 worker 内按 16ms／128K 合批，renderer 在 xterm 解析完成后按 UTF-16 长度 ack；未确认超过 100K 暂停 PTY，降到 5K 恢复，10 秒无 ack 强制恢复。
- renderer 的 xterm 实例随标签存活（`src/renderer/src/terminal/runtime.ts`），切换标签只把元素挪进屏外 `contain: strict` 的 parking 容器，标签从 store 消失时先 dispose 终端再清理 WebGL 并关闭 shell；`TerminalPanel` 懒加载。
- 停放后的终端等待 2 个动画帧加短暂宽限期后再释放 WebGL（快速切回直接复用暖上下文，最多保留 2 个停放态 WebGL 上下文）；释放时以及 `ensureTerminal` 后台初始化、隐藏态丢上下文时，均把 xterm 的 `RenderService` 切到零开销空渲染器而非退回 `DomRenderer`（否则 xterm 会把 `DomRenderer.handleResize` 排进 `_pausedResizeTask` 的 `requestIdleCallback`，在切到其他大 DOM 标签后逐字符触发 `WidthCache._measure()` 强制回流并锁死主线程数秒）；切回可见时再重挂 WebGL（WebGL 不可用时才恢复 `DomRenderer`）。`<html>` 主题变更跳过未变值且不唤醒停放终端，切回时补同步。
- 字体只给终端用 Nerd Fonts v3.5.1 的 Lilex Nerd Font Mono（四个字重 woff2，OFL，`src/renderer/src/assets/fonts/lilex-nerd-font-mono/`），等字体加载后才 open/测量并启动 shell；聊天与代码块仍用 `@fontsource-variable/lilex`。
- WebGL 渲染失败或丢失上下文时退回 DOM 渲染。
- 背景透明，前景、光标、选区与 16 色来自各主题的 `--terminal-*`，随 `<html>` 属性变化同步。
- 按键先匹配终端自己的绑定（清屏、全选），再把窗口级快捷键交给应用，但单独 Control（不带 Command/Shift/Alt）的组合始终是 shell 输入，App 的 capture 监听同样跳过 xterm 内的这类按键；macOS 上其余 Command 组合除 C/V（复制粘贴）外都不进 shell；按住 Cmd/Ctrl 点击链接才用系统浏览器打开。
- 打包：node-pty 在 `dependencies` 并 `asarUnpack`；1.1.0 的 macOS `spawn-helper` 发布时缺执行位，`postinstall` 的 `scripts/prepare-node-pty.ts` 补 0755；macOS/Windows 用其 N-API 预编译，Linux 需 `trustedDependencies` 放行现场编译。

## 输出的重启保留

- 终端输出的重启保留：PTY worker 为每个终端维护 `$PIG_DIR/terminals/<uuid>.json`（`{version: 1, cwd, history}`，0600，目录 0700；文件读写在 `src/main/terminal/history-file.ts`，命名与清理在 `history.ts`）。
- `history` 由 headless 解析器经 `@xterm/addon-serialize` 编码（不含备用屏幕与终端模式，超过 1M 字符时逐级减少 scrollback），在解析链上取值以保持与输出同序；有输出、clear、resize 后最多每五秒写一次，正常关闭仍写最终记录。
- 同一终端的文件读写按队列串行，最终目录查询也在队列内；同 ID 的新 spawn 等待队列完成再读取，等待期间的请求按序重放，shutdown 也等待这些启动。
- 已 close 的旧 shell 不再转发 output／exit，避免晚到消息影响同 ID 的新终端。
- 迟到的写入不会重建已删除的记录。
- 关闭消息是 `close`（替代原 `kill`），带 `history: 'keep' | 'discard'`：标签被关（含 shell 退出自动关、`terminal_close`）为 discard，已退出的 shell 也会收到以删除记录；窗口关闭、renderer 重载与退出应用为 keep，先查 shell 当前目录（macOS `lsof`、Linux `/proc/<pid>/cwd`，Windows 不查）并写最终记录，再挂断 shell，`shutdown` 等这些写入完成才应答。
- 启动 shell 时同步读取记录：保存的目录仍存在就在该目录启动（`spawned` 回传实际目录，`terminal_tabs` 的 initialDirectory 随之变化；标签所属的 worktree 仍以 `tools` 的 cwd 为准），历史（不加任何分隔提示，新 shell 从下一行开始）作为第一段输出同时进入 renderer 与 headless 解析器（`terminal_read` 可读到旧输出）；记录无法读取时在面板显示错误，shell 照常启动，下次写入覆盖。
- main 启动时在建窗口前删除不在 `tools` 终端列表里的记录（例如从未显示就被关闭的标签）。
- 输出可能含敏感内容，只靠文件权限保护。

## Agent 工具与输入审批

- Agent 终端能力由内置内联扩展 `terminal`（`src/main/features/terminal/extension.ts`）提供（固定启用，子 agent 排除），经同目录 `agent-host.ts` 调用 `TerminalAgentController`，提供 `terminal_tabs/open/read/type/press/release/wait/switch/close` 九个 deferred 工具。
- main 的 `TerminalAgentController` 校验会话所属窗口并维护独占控制，一个会话同时控制一个终端；接管另一个释放旧控制，不结束 shell。
- 终端租约与本轮活动分开：打开、切换、读取、输入或等待时点亮四边流光、底部点阵和可拖动控制条；`agent_end` / `agent_settled` 仅熄灭光效，保留右上角释放入口。仅列出标签或开始无关轮次不点亮。光效不拦截手动输入，不改变 PTY 尺寸。
- 控制条「接管」保留独占配对并切为用户控制，取消在途读取、等待、审批和排队操作；期间该会话所有终端工具（含 open/switch/release）拒绝执行，回合结束不隐藏用户控制条。「交回 Agent」换新租约并向原会话发送先读屏再继续的提示。「停止」中止运行中的会话后释放控制；聊天区停止仅结束回合，不释放配对。
- 新建经 `terminal:agent-open-request/answer` 让所属 renderer 在会话 worktree 后台创建，`ensureTerminal` 初始化并停放同一 xterm，等待 shell 就绪才应答，不切标签、不抢焦点；拒绝迟到应答后清理孤立标签。
- worker 用 `@xterm/headless` 和同版本 Unicode11 解析 PTY 输出，串行处理输出、resize、快照，滚动历史最多 5000 行、读取最多 500 行／32768 字符，返回光标、备用屏幕、输入模式及输出版本，不把 headless 自动响应再写回 PTY。
- Cmd+K 经 worker 发有序 clear 标记，前后输出与两端 parser 同序，不能只清 renderer 历史。
- 工具读取按不可信文本 fence 返回。
- `terminal_wait` 每 100ms 轮询快照，支持单行字面文本、版本推进或静默间隔（文本与静默互斥），默认 10 秒、最多 120 秒；静默按单调时钟从最近观测到的版本变化起算，不推断命令完成。
- `afterVersion` 只要求快照版本更新，不能证明文字是新出现的；未指定时文本可立即匹配、静默从调用开始，无其他条件时等待本次初始版本之后的新输出。
- wait 不占输入队列，以便 switch/close 立即使旧控制等待失效。
- `terminal_switch` 默认不切 UI，`activate=true` 才经同一请求/应答通道激活，main 核对窗口、会话和确切 ID。
- `terminal_close` 仅允许本会话通过 open 新建的终端（内存创建登记跨 release 保留，tabs 返回 canClose），接管用户或其他会话创建的只能释放；先取消控制并移除主进程 PTY，再请求 renderer 移除标签，已开始 kill 后不因工具取消放弃 UI 清理，已关闭父会话不阻止授权后的清理应答。
- 输入按会话串行，按 bracketed-paste/application-cursor 模式编码，成功仅表示输入已发送，不推断命令完成。
- `terminal_type` / `terminal_press` 在实际持有的终端内审批：默认模式显示完整输入并提供「本次允许 / 允许此终端（本会话） / 拒绝」，授权只适用于当前会话与终端 ID 的组合，会话关闭后失效；只读拒绝，完全访问不询问。
- 审批绑定控制租约，释放、关闭、shell/PTY host 退出或权限模式变化取消等待，权限监听持续到输入真正写入，写入前再次检查控制与模式。
- 终端进程未沙箱化，创建、读取和用户手工输入不受该审批限制。
- 释放／关窗／会话关闭使旧控制读取失效，资源重载不释放；用户停止 Agent 不发送 Ctrl+C、不杀 shell，已发送输入不可撤回。
- 用户可同时人工输入；面板右上 Bot 按钮复用浏览器的运行中直接释放／停止后释放及空闲确认，main 按 expectedSessionId 拒绝迟到确认。

## Agent 后台进程（processes）

用于 dev server、watch、长构建等非交互长任务（交互程序使用上方 PTY 终端，不要复用 PTY 来推断退出码）；后台进程记录不跨重启恢复。

- 由内置内联扩展 `processes`（`src/main/features/processes/extension.ts`）提供（固定启用，子 agent 排除），以 deferred 工具归入 `process` namespace 并列入 `pig_servers`，提供 `process_start/list/read/wait/stop`，经同目录 `host.ts` 调用 `BackgroundProcessController`（`src/main/features/processes/`）。
- 启动区分沙箱与无沙箱路径：沙箱路径由可信 `/bin/sh -c` 启动包装命令，环境经 `sandboxEnvironment` 工具链白名单过滤；无沙箱路径在 Unix 用选定 shell 的 `-c`，Windows 用非交互 PowerShell。基础环境来自已导入登录环境的 `process.env`，去掉 `PIG_DIR`、`ELECTRON_*`、`FORCE_COLOR`，设置 `NO_COLOR=1`、`TERM=dumb`；沙箱与降级审批见 [权限](permissions.md)。
- stdin 关闭、stdout/stderr 走管道而非 PTY；默认目录为会话 worktree，可传相对或绝对 cwd，目录不存在直接报错。
- 每个进程独占进程组，停止时先 SIGTERM，1 秒后对进程组 SIGKILL（shell 退出后仍执行，子进程可能忽略 SIGTERM）；Windows 改用 `taskkill /T /F` 杀整棵树（未验证）。脱离进程组的守护进程可能持续占管道，因此 shell 退出 1 秒后强制断开管道，防止停止、等待与关会话挂起。
- 行输出版本取首次出现时版本，未完成行补换行后不变；输出去 ANSI，`\r` 进度只留末段，每进程最多 5000 行／1M 字符，读取最多 500 行／32K 字符并以不可信 fence 返回（两管道无共同顺序）。
- `process_wait` 带 text 时字面匹配最近 500 行（`afterVersion` 限定新输出），进程先退出则报错；不带 text 时等退出并返回退出码，默认 10 秒、最多 120 秒，超时报错，取消不停止进程。每会话最多同时运行 8 个、保留 32 条记录。
- 进程归会话所有：`disposeLiveSession` 调 `closeSessionProcesses` 杀掉并忘记该会话进程；应用退出时 `shutdownProcesses` 等待全部进程组 SIGKILL 完成。
- Agent 未观察到的结束（自行退出含退出码 0，或用户在 UI 停止）由插件 `session_start` 挂载的投递函数发隐藏 `process-exit` custom message（`triggerTurn: false`：运行中排在本批工具结果后，空闲写入会话等下一轮，不开新一轮）；Pig 自身清理（关会话、退出）不投递。
- 输入框右侧 `ProcessStatus` 按钮（位于子 agent 与 Review 状态左侧，无记录时隐藏）订阅 `src/shared/processes.ts` 契约的 250ms 合并快照 `processes:changed`（stop/remove 仅接受 UI 主 frame）；运行中外环转动、有 `failed` 时右上红点；UI 状态区分用户／Agent 停止（`stopped`）、自行退出码 0（`exited`）与其余失败（`failed`）。

## 相关入口

- 标签、cwd、分屏的重启恢复见 [工作区](workspace.md)。
- 终端进程不在命令沙箱内；后台进程命令权限和域名询问见 [权限](permissions.md)。
