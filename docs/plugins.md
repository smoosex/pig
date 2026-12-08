# Plugins

## Loading and ownership

Pig ships a fixed set of 9 built-in extensions and does not install external npm/Git/local Pi packages or expose a global Plugins settings page. Pi CLI packages and extensions are never loaded merely because they appear in Pi settings. Idle sessions reload resources immediately when settings change, while active tasks finish first. Auxiliary runtimes and child agents use their own explicit loadouts.

Configure **Review**, **Web**, and **Subagents** under **Settings → General → Built-in features**. Per-session tool switches remain available in each session's capability menu.

Persona and Observational Memory are built-in conversation features, not plugin entries. See [Persona](persona.md) and [Memory](long-term-memory.md); their reload path is independent of built-in extension paths.

Ordinary sessions bind extensions in `rpc` mode with Pig's `createExtensionUI` in `src/main/pi/session-registry.ts`. Dialog and approval replies are window-bound; this is not a full terminal TUI compatibility layer. Extension-driven new-session/fork replacement is explicitly refused rather than reporting a fake success.

## Built-in plugins and UI

- **pig-review** uses the private command panel and per-session indicator. Model selection, validation, fallback and restoration have one authoritative description in [Settings](settings.md).
- **pig-web** provides web_search / web_fetch / web_read. See [Web](pig-web.md).
- **pig-browser**, **pig-terminal**, **pig-process**, **pig-settings**, **pig-session**, **pig-kanban** and **pig-subagent** use thin registration layers plus host bridges. Read the matching module document before changing their tools or lifecycle.

System notifications are shown only for the active session and expire eight seconds after receipt, including while a session is inactive. Pig retains at most five notifications per session and twenty across the window, dropping older notices first. Switching sessions does not renew their lifetime. Long messages never open a modal automatically; their notification has an explicit details action that consumes the notice while keeping its full text open. `src/main/plugins/pig-ui.ts` shares the system-plugin host registry across the SDK's jiti loader and Pig main, while `src/main/pi/system-plugin-ui.ts` owns pending review requests and window-bound replies. These are Pig implementation APIs, not a third-party `ctx.ui` compatibility layer.

## Fixed scopes and tool grouping

- 内置系统插件采用固定生效策略（不再读取旧 `plugins.json` 范围开关）：`pig-review` 仅在项目工作区加载；`pig-web`、`pig-subagent`、`pig-browser`、`pig-terminal`、`pig-process`、`pig-settings`、`pig-session`、`pig-kanban` 在项目和历史 Chat 目录均启用。
- `enabledPluginPaths(scope)` 按会话类型过滤固定内置清单，并跳过缺失的内置文件。
- Bot 主会话使用 `botMainPluginPaths()`（`pig-web`、`pig-settings`、`pig-kanban`）；托管项目运行使用 `botManagedPluginPaths(overlay)` 按读/写和浏览器权限筛选内置集合；子 agent 经 `subagentPluginPaths` 排除 `pig-subagent`、`pig-browser`、`pig-terminal`、`pig-process`、`pig-settings`、`pig-session`、`pig-kanban`。
- 会话能力面板的工具页按来源折叠分组：「内置」只含 Pi 自身工具（builtin 与 codemode / tool_search 等 inline），逐个开关；「Pig 插件」与「其他来源」每个插件只占一行、一个开关，名称取内置清单名称（`toolProvidersByPath()`，未登记的扩展文件按文件名），分组身份使用插件注册 ID，未登记扩展使用完整路径，不能按显示名称合并同名插件。
- 插件行由 main 的 `groupPluginTools` 聚合，所有工具都启用才算开；会话偏好仍按工具名逐个记录，子 agent 与 `applySessionTools` 不感知分组。

## Packaged extensions

Keep runtime imports to supported Node builtins and SDK-aliased `@earendil-works/*` / `pi-schema` entries. Do not introduce TypeBox as the project schema API or import Electron directly from packaged TS resources. Shared contracts can be type imports; runtime bridges must be packaged. See [SDK maintenance](sdk-maintenance.md).
