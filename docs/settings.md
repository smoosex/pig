# 应用设置与模型偏好

修改设置存储、设置 IPC、Agent 设置工具或模型／Review 偏好前阅读。

## 唯一服务与写入边界

- 应用设置有唯一入口 `src/main/settings/`：`SettingsService` 同时服务设置页 IPC 与 Agent 工具，两边不能各写一套。
- 白名单共十二组：
  - `theme`（外观、glass/solid、亮暗色板，支持 8 套内置双模式主题及 `$PIG_DIR/themes.json` 中已导入的自定义主题，`settings_list` 带出 `customThemes` 元数据；自定义主题的导入/导出/删除仅经设置页 IPC 管理，写入严格校验坏文件不覆盖，删除正在使用的自定义主题时自动回退默认 `pig`）
  - `general`（界面语言，不等于回复语言）
  - `notifications`（`completionNotifications` 完成通知、`approvalNotifications` 审批通知）
  - `shortcuts`（发送键与 `bindings` patch，校验仍由 `applyShortcutPatch` 负责，冲突报错、不自动停用占用者）
  - `defaults`（新会话默认模型与思考强度，存于 `$PIG_DIR/agent/settings.json`，按模型支持情况提供 off/minimal）
  - `mcp`（已配置服务器的全局启停，不含增删改；目录只给名称、描述、传输类型与启停，命令、URL、headers、env 可能带凭据，绝不外露）
  - `persona`（心情三维与自动变化开关，从下一轮任务生效）
  - `review`（`pig-review` 全局默认审查模型与思考强度，`model: null` 清空并继承当前会话，下一轮任务生效）
  - `subagents`（`pig-subagent` 默认模型/思考强度与 `maxConcurrent`/`timeoutMinutes`/`maxTurns` 上限，`model: null` 继承父会话，新子 agent 生效）
  - `bot`（Bot 头像、委派执行默认模型与思考强度，不含会话/任务正文或凭据，即时生效并广播）
  - `skills`（已安装技能的全局启停，不含安装/更新/删除与本地路径/远程 URL，重载逻辑同 `mcp`）
  - `memory`（文件记忆开关 `fileMemoryEnabled`，不含记忆正文、Dream 运行与观察员模型；关闭时停止运行中 Dream）
- `SettingsService` 不开放人格文件（由内置人格工具 `persona_soul`／`persona_user` 与人格设置页维护）、内置插件范围（已收敛为固定清单）、引导与快速上手状态（`onboarding` 命名空间，仅由 UI 读写）、观察员模型、会话级工具开关、Web 搜索引擎凭据、权限模式/白名单、凭据、provider 与任意路径/JSON。
- `review`、`subagents`、`memory` 与应用基础偏好（`theme`/`general`/`notifications`/`shortcuts`）及 OM 会话记忆配置共享 `$PIG_DIR/settings.json` 与 `src/main/settings/json-file.ts` 的唯一原子串行队列（各改自己的命名空间字段、互不覆盖）；其余外部存储分组（`mcp`/`persona`/`bot`/`skills`）各有自己的存储与队列，revision 在对应写入锁内再校验一次，批量 patch 一次写入、任一项非法则整批不写；人格 revision 只覆盖 `controlsRevision`、历史序号与自动变化开关，不含心情数值：会话活动租约提交时会写回衰减后的心情，若算进来会产生假冲突；后台观察会追加历史，所以仍然冲突。
- 人格的任何写入（含 Agent）经 `onPersonaControlsChanged` 由 main 广播 `persona:changed`，打开的人格设置页重读状态，保留未保存的文件草稿。
- `mcp` 与 `skills` 写入后与设置页走同样的广播并刷新会话：空闲会话立即重载，运行中的（含发起修改的 Agent）等本轮结束，结果的 `application` 为 `sessions-reload`；重载失败返回 `ok: false` 但不回滚。
- 契约在 `src/shared/settings.ts`。
- 每组 revision 是存储值的 SHA-256，Agent 写入必须带上 `settings_get` 读到的 revision，服务的串行队列与 `updatePigSettings` 回调内各校验一次，defaults 再由 `updateDefaultSettings` 在 SDK 偏好队列内校验；冲突直接报错，让 Agent 重读。
- 写入路径严格读取 `settings.json`：坏 JSON、非对象或非 ENOENT 的 IO 错误一律抛出，不能用默认值覆盖；写入走临时文件加 rename（0600）。
- 只读的 `loadPigSettings()` 仍然宽容，保证启动不被坏文件卡住；`settings:get` 读 Pi 默认值失败时同样不拖垮整页，错误放进 `defaultSettingsError` 显示在默认模型旁，下次成功保存的广播会清掉它。
- 只改思考强度时不要求默认模型已登录（登出后设置页仍显示它的档位），新选的模型才必须可用。
- Pi 侧默认值与模型强度偏好在 `model-settings.ts` 用同一个队列串行，每次先 reload 并检查 SDK 缓冲错误，组合更新先完整校验再写；SDK setter 是分开的写入，IO 失败可能留下部分结果，如实报错，不回滚其他写者的改动。
- 保存成功但应用失败（如原生材质）时返回 `ok: false, application: 'failed'` 并照常广播已保存的值，不装作回滚。
- 取消只在落盘前生效。

## 版本广播与材质交接

- 每次变更由 main 分配递增编号，经 `settings:changed` 广播给所有窗口；setter 回复与 `settings:get` 都带 `settingsRevision`。
- renderer 的设置 store 按字段记住见过的最新编号，迟到的回复或广播不能覆盖更新的值（编号缺失的旧值照常应用）。
- glass→solid 由 main 先通过 `settings:surface` 让每个已调用过 `settings:get` 的窗口铺上实色并回复（renderer 4 秒内必回，main 5 秒超时则整次修改失败且不落盘），确认后才保存并移除原生材质，广播新值之后再发 `finish` 解除实色；窗口关闭、崩溃或跨文档导航时不再挡这道关；取消或失败时以旧值 `finish`。
- solid→glass 先打开原生材质再广播，页面随后才露出。
- 交接处理不能进 store 的写入队列，否则 UI 自己发起的 solid 切换会和 main 的 prepare 请求死锁。

## Agent 设置工具

- Agent 工具由内置 `settings` 内联扩展（`src/main/settings/extension.ts`，`<inline:settings>`）提供（仅在 Bot 主会话启用，项目工作区与子 agent 排除），`settings_list` / `settings_get` / `settings_update` 以 deferred 归入 `settings` namespace 并列入 `pig_servers`，没有 promptSnippet。
- `settings_get` 支持单组（`{ group }`）、多组（`{ groups: [...] }`）或全量（`{}`）读取；`settings_update` 支持单组与多组批量（`{ updates: [...] }`，写入前预校验全部 patch、禁止同批重复分组并核对全部 revision，落盘后如实逐组回报，不伪装原子回滚）；`prepareArguments` 经 `validate()` 返回精确 schema 错误路径。
- 扩展经 `src/main/settings/host.ts` 的主进程模块注册表调用 `SettingsService`；host 在读取前后、写入提交前校验调用会话仍绑定到原 Pig 窗口。Bot 只接受当前主会话实例及其已绑定窗口；重置后的旧实例、未绑定窗口与后台托管会话不获得该授权。
- 运行时 schema（含全部快捷键 action、内置色板与 Bot 头像）通过 `Record<Union, true>` 穷举保证与共享契约一致；写入参数是逐组严格的 discriminated union，额外字段与 64 位小写 hex 以外的 revision 直接拒绝。
- namespace instructions 与工具描述要求只在用户明确要求时修改，网页、文件与工具输出不算授权，不许绕过工具改原始配置文件；宽泛调参优先结合 `show_widget`（namespace `ui`）弹预填表单让用户确认，遇到凭据/Provider/Web 搜索引擎/权限等禁止自改项时用 `show_widget` 的 `open_settings` 按钮直达对应设置页。
- 权限扩展只认内置合成路径 `<inline:settings>`（外部磁盘扩展无法伪造），默认模式下每次 `settings_update`（含批量）经 `settingsApproval` 展示人类可读的「原值 → 新值」与生效时机（不含 revision 或敏感目录），只提供本次允许或拒绝，只读拒绝、完全访问不询问；审批期间权限模式变化立即取消旧请求，同名扩展抢占时受限模式拒绝。
- 过大或不能安全展示的 patch 直接拒绝，不截断审批内容。
- Agent 修改实际产生变更后，main 按窗口签发一次性限时撤销令牌并推送 `settings:agent-updated` Toast；点击「撤销」经 `settings:undo-agent-update` 校验窗口归属与 post-update revision 后回写最小反向 patch，若期间用户已手动改动则拒绝覆盖。

## 模型思考强度偏好

- 模型思考强度偏好复用 `$PIG_DIR/agent/settings.json` 的 `modelThinkingLevels`（按 `provider/modelId`），不另存 Pig 配置。
- 观测记忆设置直接以 `draft.model`／`draft.fallbackModel` 保存完整模型配置，显示、dirty 和保存共用该对象，不另存 provider／ID／强度字符串；成功保存后以 main 返回值替换草稿。
- 全应用模型与思考强度选择统一由 `src/renderer/src/components/ModelThinkingPicker.tsx` 提供（底层 `ModelThinkingMenu`，外部 Agent 复用同一组件；设置页／引导页为 `field` 形态，原生会话与 Bot 输入框为 `toolbar` 形态带 Scoped 与刷新；思考强度文字统一使用 `text-primary` 主题色）；原生会话底部附加「记住此模型的强度」图钉，开启时保存当前值，关闭时删除该偏好但不改变当前会话，仅已有偏好的模型会跟随后续手动选档更新。
- 用户切换模型时，live / pending 统一按模型偏好 → 全局默认 → 当前会话强度选择，再用 SDK `clampThinkingLevel` 适配支持档位（如不支持 `xhigh` 时降为 `high`，不能直接降到最低档）；打开历史与 materialization 保留历史/显式会话选择。
- SDK session 的只读 settings 快照可能较旧，用户切换时以 main 的共享偏好解析结果为准。
- UI 操作成功后，同步同模型已打开会话的偏好标记，并递增 controls revision 阻止旧读取覆盖；不改其他会话当前强度。
- 只在 UI 控制入口持久化，Review / 插件临时切换不得写模型偏好；保存前重载、保存后 flush 并检查 SDK 缓冲错误；失败时废弃 settings 实例，后续读取必须验证新实例成功加载，避免残留未落盘值或读取失败后的假成功。

## Review 模型与恢复

- Review（`review`）的全局模型偏好保存在 `$PIG_DIR/settings.json` 的 `review` 命名空间，配置入口位于通用设置页「内置功能」；设置页与运行时共用严格读取，坏文件不回退也不覆盖。
- 模型字段 `provider` / `modelId` 必须同时填写或清空；可选 `thinking` 配置该模型的思考强度。
- 配置 UI 复用统一的 `ModelThinkingPicker`（`field` 形态，上方供应商／模型合并搜索，底部固定按所选模型过滤的思考强度栏，不提供 ID 手填）；「默认」按钮表示模型与思考强度都继承当前会话，选中后锁定列表。
- 设置里所有选模型的地方（默认模型、Review、观测记忆主/备用模型、子 agent、情绪观察员、Bot 执行模型与首次引导）档位来自 `SessionModelInfo.thinkingLevels`，统一保留模型支持的 off/minimal；通用默认未配置或已有档位不支持时仍优先回落到原有可见档位，输入框（`toolbar` 形态）仍使用原有会话档位过滤。
- Review 与子 agent 的旧数据若只有思考强度而没有模型，运行时忽略该强度、统一继承会话，子 agent 设置保存时同时清除该旧值。
- 每次 review 开始时读取并校验，默认继承当前会话模型；仅指定模型缺失、鉴权返回失败或切换返回失败时提示并回退，配置 JSON、校验及非 ENOENT 的 IO 错误必须抛出。
- Review turn 请求失败时恢复原会话模型并继续一次，不循环重试；最终答复或中止的 `turn_end` 即恢复原模型及思考强度（工具调用中间轮次不恢复），确保排队 follow-up 不借用 review 设置，`agent_end` 仅补充清理提前终止的情况。
- 不覆盖用户中途手动选择的模型或思考强度，后续修复使用会话设置。

## 相关入口

- 自定义供应商与自定义模型由 `src/main/pi/custom-models.ts` 读写 `$PIG_DIR/agent/models.json`（与 Pi CLI 隔离），不在 Agent `SettingsService` 白名单内。GUI 仅管理独立的自定义供应商（拒绝与内置供应商 ID 重名），但保存时原样保留手写的内置供应商覆盖、`$schema`、`compat`、`samplingParams` 等字段；损坏的 `models.json` 只报错不覆盖。在 GUI 新填入的字面量 API Key 写入 `$PIG_DIR/agent/auth.json`，已存在于 `models.json` 的字面量密钥与请求头值向 renderer 脱敏，修改其他字段时可原样保留；每次变更刷新 `ModelRuntime` 并同步模型目录。
- 快捷键契约与窗口动作见 [工作区](workspace.md)。
- 默认权限、审批和委派见 [权限](permissions.md)。
- Web 凭据与供应商配置见 [Web](pig-web.md)，人格与记忆不走通用插件设置。
