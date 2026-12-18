# 架构、会话与数据边界

修改 runtime、会话投影、IPC、数据持久化或打包边界前阅读。功能级规则由对应专题维护。

main / preload / renderer 三层边界；preload 在 renderer 进程的隔离上下文中暴露白名单 API。
会话 pi SDK 跑在 main；分支命名例外，使用无工具、不保存会话的短生命周期 utility process：

```
renderer (React，沙箱)
   ↕  preload contextBridge（window.api）
main (Node，拥有 pi session)
```

```
src/
├── shared/         IPC 契约、跨进程数据结构
├── main/           窗口、IPC、pi session
│   ├── pi/         session 生命周期、模型设置、投影、事件桥、JSONL 读取
│   └── ipc/        invoke / push
├── preload/        白名单 API
└── renderer/src/
    ├── stores/     zustand（sessions 按 catalog / tabs / conversation 分 slice）
    ├── hooks/      React 生命周期绑定
    ├── ipc/        window.api 封装
    ├── chat/       事件路由、思考计时、turn 聚合
    ├── themes/     完整语义色板
    └── components/ 按 composer / turn / sidebar / settings 分组；shadcn 在 ui/
```

## 会话事实与生命周期

- 会话真相在 `$PIG_DIR/agent/sessions/` 的 JSONL。
- UI 状态跟 Pi messages/turns，不要另做一套扁平 ChatMessage。
- 普通会话通过 `createSessionRuntime` 构造，注册与释放由 `src/main/pi/session-registry.ts` 及会话生命周期模块协调；内置功能的状态归属和清理见对应专题。
- 打开已有会话时，renderer 在无同会话关闭冲突的前提下先乐观切入加载态标签，主进程前台历史 worker 增量回扫尾部 JSONL 并跳过首屏不展示的 `toolResult` 正文解析，后台 worker 随后扫描 JSONL 建立分支索引和每轮摘要。两个 worker 分开排队，尾页与图片可以在索引或文件变更统计期间读取。会话关闭或转为 live 时取消待处理的会话读取，旧文件和索引无法判定的行交给 SDK。
- 工作区新挂载历史对话时首帧先挂最后 6 轮填满视口，下一帧再补齐到 20 轮；文件引用悬停卡片仅在悬停或聚焦达到延时后按需挂载。切回已保留的聊天时，首帧用已挂载的消息锚点恢复阅读位置；小地图的阅读进度在后续帧更新，条目只在进入小地图的窗口时投影。
- 后台已运行的 live 会话被标签页中途打开时，`event-bridge` 维护的活跃运行快照（`SessionLiveState`）随 `session:open` 一并返回，同时 `display` 只截取本次运行前的分支前缀，避免持久化半截历史与后续流式事件分裂或丢失流式状态。Renderer 打开期间暂存同会话事件，快照游标之前的事件不重放，之后的事件在快照装载后按序应用（包括已在途中结束的运行）。

## 数据目录与 SDK 文档注入

- Pig 自己的数据：开发时 `cwd/.pig`，打包后 `$HOME/.pig`，`PIG_DIR` 作为最高优先级覆盖（启动方式见根 [AGENTS.md](../AGENTS.md)，开发时不要带上它）。
- Worktree 在该目录下 `worktrees/<项目名>/<uuid>`，同名项目撞目录时才加路径哈希；重命名只改 Git 分支，不改目录。
- Pig 的 Pi SDK 状态全部独立在 `$PIG_DIR/agent/`（主进程启动时将 `PI_CODING_AGENT_DIR` 固定为 `$PIG_DIR/agent`，`shell-env` 忽略宿主 shell 的 `PI_CODING_AGENT_DIR`，终端／后台进程／非沙箱 Shell 子进程均剥离 `PIG_DIR` 与 `PI_CODING_AGENT_DIR` 防止劫持独立 `pi` CLI）：含 `auth.json`（登录态）、`models.json`（自定义供应商与模型）、`settings.json`（默认模型／思考强度／`modelThinkingLevels`／`enabledModels`）、`sessions/`、`skills/` 与可选 `AGENTS.md`，与 `~/.pi/agent/` 完全隔离。
- 所有会话（含工作区、Bot 与子 agent）经 `createSessionRuntime` 加载 `src/main/pi/pig-docs.ts`（辅助 loader 不带），用同名自定义章节原位完全替换 SDK 的 `docs`（不保留 Pi CLI 文档、不向常驻提示词暴露 `$PIG_DIR` 内部路径）：按会话面微调首句（工作区明确说明直接改应用设置与跨项目委派仅在顶栏 Bot 可用，本地应引导至设置页、`show_widget` `open_settings` 卡片或 Bot；Bot 正常使用内置工具；子 agent 仅保留极简约束），并在用户询问 Pig 自身用法／主题／权限／快捷键／记忆／数据位置时按需 `read` 随包附带的 `resources/pig-guide.md`（打包后经 `extraResources` 位于 `process.resourcesPath/pig-guide.md`，不在 asar 内且在所有权限模式下可直接只读）；路径不变时文本不变，不产生补丁。
- 新增或变更用户可见功能、主题规范、权限模式或默认快捷键时同步更新 `resources/pig-guide.md`。

## 进程与接口

| 位置                                 | 职责                                                                    |
| ------------------------------------ | ----------------------------------------------------------------------- |
| `src/shared/api.ts`                  | 跨进程 DTO 与 `SessionApi`，不依赖 Electron 或 React                    |
| `src/shared/session-images.ts`       | `pig-image` URL 的形状与解析；renderer 只把 url 当不透明字符串          |
| `src/preload/index.ts`               | IPC 白名单，用共享契约检查暴露的接口                                    |
| `src/main/ipc/`                      | 接收请求、解析窗口、调用业务模块、返回 DTO                              |
| `src/main/session-image-protocol.ts` | 注册 `pig-image` scheme 并按需返回图片字节                              |
| `src/main/app-url.ts`                | 窗口只允许停在自己的 UI 上（含重定向）                                  |
| `src/main/shell-env.ts`              | 启动时从用户登录 shell 导入 PATH 与缺失的环境变量（GUI 启动不继承终端环境） |
| `src/main/features/browser/`         | 内嵌预览的视图生命周期、导航安全、截图、元素拾取与内联 `browser` 工具扩展 |
| `src/main/features/terminal/`        | 终端归属、shell 与环境选择、PTY utility process 与内联 `terminal` 工具扩展 |
| `src/preload/browser-guest.ts`        | 网页隔离上下文中的元素拾取，不暴露 Pig API |
| `src/main/project-directory-browser.ts` | 应用内添加项目的本机目录浏览、真实路径校验与目录列表 |
| `src/main/open-project-sessions.ts`  | 持久化已打开会话、活动标签与标签顺序（Worktree 和无项目独立工具标签）；与 session 生命周期分离 |
| `src/main/pi/session-jsonl.ts`       | 按行索引 JSONL，只解析要用的行；担保不了就报错让 SDK 接手               |
| `src/main/pi/session-source.ts`      | pending / live 会话统一的只读条目视图                                   |
| `src/main/features/registry.ts`      | 9 项固定内置功能注册表（内联 `<inline:<id>>` 工厂、作用域筛选与工具分组映射） |
| `src/main/pi/web-search-settings.ts` | 内置 `web` 搜索配置读写（`$PIG_DIR/web-search.json`，权限 0600） |
| `src/main/skills/`                  | 个人 Skills 清单、本地引用、远程副本与手动更新、启停偏好及 skills.sh 搜索 |
| `src/main/features/subagents/`       | 子 agent 的排队、上限、生命周期、结果投递、落盘与内联 `subagents` 工具扩展 |
| `src/main/features/kanban/`          | 本地看板存储（`$PIG_DIR/kanban/kanban.json` 与 `images/`）及内联 `kanban` 工具的项目与权限门控 |
| `src/main/features/widgets/`         | 统一非阻塞 `show_widget`（namespace `ui`）协调服务与内联扩展（沙箱 HTML 画布、主题适配样式注入、原生交互表单与设置直达入口） |
| `src/renderer/src/ipc/api.ts`        | renderer 的接口入口，复用共享类型                                       |
| `src/renderer/src/lib/highlight.ts`  | Shiki 高亮（WASM 引擎、按可见性触发、LRU 缓存）                         |

新增跨进程字段时先改共享契约，再改 main 的生产端和 renderer 的消费端。
不要在 preload 声明、renderer 或 main 各复制一份接口。

main 向 UI 发起的浏览器、终端和会话控制请求共用 `src/main/ipc/pending-reply.ts` 的请求生命周期：统一清理超时、取消、发送异常及已结算请求。各 IPC 模块仍持有自己的 pending 清单，校验 UI 主 frame、窗口／会话实例、资源归属和应答内容，并在窗口重载／关闭时拒绝所属请求；公共工具不代替这些授权检查。

## 文件修改记录

- `src/main/pi/session-file-changes.ts` 从当前分支的原始 JSONL 条目累计成功的 edit／write 操作，不等同于 Git 净差异，不读取文件当前内容来重建历史。bash／终端脚本造成的修改目前不在记录范围内；不能解析命令文本猜测差异，也不能拿当前 Git 状态冒充本轮历史。
- 直接调用使用 toolResult 的 `details.patch`／`diff`。嵌套调用由 `session-file-change-records.ts` 在工具完成时捕获最终结果，将操作 ID、最外层调用 ID、实际路径和差异写入 `pig-file-change-v1` custom entry；只存文件操作证据，不存任意子工具结果，也不进入模型上下文。
- 这些条目跟随会话分支持久化，不依赖 SDK 有界 nestedCalls 是否保留参数；聚合时与 nestedCalls 去重。父脚本之后失败或未留下结果，不抹掉已经成功的文件操作。已识别的 `pig-file-change-v1` 记录校验失败时抛出 `ERR_INVALID_FILE_CHANGE_RECORD`，不静默忽略或返回貌似完整的统计。
- write 只记录本次写入内容，沿用整份内容计为新增的语义，不推断被覆盖的旧内容。旧会话未记录的 edit 差异继续显示不可用，不用当前 Git 状态或替换参数补造。
- 文件变更摘要由后台 worker 按分支叶子缓存。显示含工具过程的历史轮次后调度统计，文件引用悬停可立即请求。

## 会话树与分支切换

- 会话树左键点击节点直接跳转（不总结），右键菜单提供「直接跳转 / 总结并跳转 / 自定义提示词总结」，只有自定义提示词会弹出输入框。
- 总结走 SDK `navigateTree`（summary 接在 Pi 自己选的叶子上，不再按轻量恢复重新 branch），不总结保留原轻量切换；两者都复用 `restoreSessionUserPrompt` 恢复图片与粘贴附件。
- main 用 `isNavigatingSessionBranch` 在准备会话前占位，prompt、bash、手动压缩入口都会拒绝；renderer 的 `isNavigatingBranch` 覆盖请求到目标分支 hydrate 完成，期间输入框禁用、树对话框不可关闭并显示进度，总结可经 `abortBranchSummary` 停止，取消结果保留当前分支与草稿。

## 回复书签

- 回复书签是 UI 功能，不使用 Pi 的会话树 label，也不进入模型上下文。
- `src/shared/bookmarks.ts` 是唯一 IPC 契约；main 的 `BookmarkStore` 将会话引用、turn ID、稳定的 assistant 回复 entry ID 与短预览保存到 `$PIG_DIR/bookmarks.json`（0600），严格读取、串行原子写入，坏文件不能覆盖。同时支持原生项目会话（`kind: 'project'`）与外部 CLI Agent GUI 会话（`kind: 'external-agent'`，使用规范绝对轮次 ID `turn-<turnIndex + 1>`）。
- 书签身份使用 `DisplayTurn.replyEntryId`，不使用会被追加压缩／总结改变的 `lastEntryId`；后者仍用于保留完整 turn 的分支操作。
- 书签只接受所属 UI 主 frame 对已持久化回复的操作，内容由 main 从会话投影（或外部 Agent 宿主历史）读取，不接受 renderer 提供回复正文。
- 顶部书签弹层汇总全部聊天，当前聊天优先分组；回复复制按钮前可切换书签，已收藏图标实心且回复轻微高亮。外部 Agent 终端模式不支持书签（弹层中对应项禁用并在悬停时提示不支持，仍可删除）。
- 点击列表先打开原会话；目标回复仍由当前分支展示时不导航分支，否则复用 `viewBranch` 到保存的 assistant entry，忙碌时拒绝换分支。
- 定位复用历史分页与 MessageScroller 的显式跳转，不另建滚动状态机；renderer 用持久化 revision 拒绝迟到快照覆盖。
- 原会话已删除时显示定位错误，仍可手动移除书签。

## 手动压缩

- 手动压缩不再是斜杠命令，入口在输入框的上下文用量弹窗：用量数字右侧「压缩」直接压缩，下拉箭头展开自定义压缩说明。
- 会话运行中（Pi 的 `compact` 会中止当前任务）、切换分支中、已有压缩（含自动压缩）进行中或尚无上下文时禁用并用 tooltip 说明原因；压缩失败由 Pi 的 compaction 事件显示在对话中，弹窗只显示 IPC 拒绝。
- 自动压缩期间保留前一段工作和压缩标记，不显示下一段工作或补位的速率统计行；压缩结束后按正常规则恢复。
- 进度条标出自动压缩阈值：`SessionContextUsage.autoCompactAt` 由 main 按 Pi `getCompactionSettings(model)` 计算（窗口减 `reserveTokens`，关闭自动压缩时为 null），live 会话用自身的 settingsManager，未构建会话用全局设置。

## 内置扩展、工具分组与系统 UI

- Pig 固定内置 9 项功能扩展，全部以具名内联 `extensionFactories`（`<inline:<id>>`）随主进程统一打包，不走 jiti 磁盘加载或 `extraResources` 拷 TS，不提供外部包安装或独立插件设置页，也不会自动加载 Pi CLI packages／extensions；空闲会话在配置变更后立即重载，运行中任务完成后重载；辅助 runtime 与子 agent 使用各自显式白名单。
- 固定作用域：`review` 仅在项目工作区加载；`settings` 仅在 Bot 主会话加载（不暴露给项目工作区）；`web`、`subagents`、`browser`、`terminal`、`processes`、`kanban`、`widgets` 在项目工作区启用。`enabledFeatureIds()` 返回项目工作区启用的功能集合；Bot 与子 agent 的裁剪分别走 `botMainFeatureIds()`、`botManagedFeatureIds(overlay)` 与 `subagentFeatureIds()`。Review、Web 与 Subagents 参数在「设置 → 通用设置 → 内置功能」配置；单会话内仍可在输入框能力菜单按需开关工具。
- 人格与观测记忆由 `src/main/features/runtime.ts` 作为会话级内联工厂注入，不暴露为 Features 工具开关行。
- 普通会话以 `rpc` 模式经 `src/main/pi/session-registry.ts` 的 `createExtensionUI` 绑定扩展，对话框与审批应答按窗口绑定，明确拒绝扩展驱动的 new-session／fork 替换。
- 系统通知（`src/main/features/ui-bridge.ts` + `src/main/pi/system-plugin-ui.ts`）仅对活动会话展示、收到后 8 秒过期（非活动期间照常计时，切换会话不续期），每会话最多留 5 条、每窗口最多 20 条（超限丢弃旧条）；长消息不自动弹框，通过显式详情动作消费通知并保留正文。
- 会话能力面板的工具页按来源分组：`Core` 仅含 Pi 自身工具（builtin 与 codemode／tool_search 等非功能内联扩展），逐个开关；`Features` 与「其他来源」每个功能占一行一个开关，名称来自 `featureToolProviders()`，分组键取功能注册 ID，不按显示名合并。`groupPluginTools` 按全部工具启用才算开，会话偏好仍按工具名逐个记录。

## Skills 的来源、导入与更新

- Skills 设置页分「已安装 / 发现」；全局清单不依赖项目目录，也不解析或加载用户配置的 packages。
- `$PIG_DIR/agent/skills` 与 `~/.agents/skills` 自动发现的文件只读，启停仅写 `$PIG_DIR/skills/registry.json`，不修改源文件；另扫描 `~/.claude/skills`、`~/.codex/skills`（遵循 `CLAUDE_CONFIG_DIR` / `CODEX_HOME`，跳过 `.system` 等隐藏目录）与 `~/.pi/agent/skills`（仅当与当前 `agentDir/skills` 不同时），默认关闭、启用记入 `skills/registry.json` 的 `enabledPaths` 按原路径直接加载（不复制，不占安装同名检查）。
- 本地导入仅在 `skills/registry.json` 登记原 Skill 目录（`localPath`），直接加载，不复制也不建软链接，移除仅取消登记、绝不删除源目录。
- GitHub 导入先按不可变 commit 探测 `SKILL.md` 再多选复制到 `$PIG_DIR/skills/installed/<uuid>/<name>/`，记录 `remote` 的 commit、ref、manifest 路径与整目录 SHA-256 fingerprint，不执行仓库代码，不走 Pi package 安装；没有 `localPath`/`remote` 的旧快照保持不变，不自动迁移。
- 远程仅支持手动检查／更新：下载完整新版本并校验后，替换前检查本地修改（含文件、可执行位及链接），有冲突直接拒绝；下载与注册表临时文件就绪后，在同步守卫内再次确认会话空闲并完成目录 swap 与注册表 rename（提交失败同步恢复旧目录并重抛 IO 错误），旧版本与移除副本留在 `skills/backups/`。
- `session-resources.ts` 的 loader 通过 `applySkillPreferences` 合并副本并按真实路径去重：Pig 个人／`~/.agents`／项目优先于导入项，导入引用优先于同路径的其他 Agent 发现项（引用关闭时不借后者绕开启用）；隔离工作区（如 Bot）排除项目 Skills 与上层目录 `AGENTS.md`，空闲会话自动重载、运行中延后至任务结束。

## 相关入口

- 会话控制、子 agent 及其审批委派见 [会话控制](session-control.md)。
- 模型和 Review 偏好见 [应用设置](settings.md)。
- 浏览器／终端标签恢复与分屏布局见 [工作区](workspace.md)。
- 独立 TS 插件构建边界与补丁见 [SDK 维护](sdk-maintenance.md)。
- `electron-builder` 只打包 production dependencies。第三方依赖按运行时 external 加载需求分区；renderer 依赖由 Vite 打包，放入 `devDependencies`，不能因被 import 就归入 production。原生 PTY 的例外见 [终端与后台进程](terminal.md)。
