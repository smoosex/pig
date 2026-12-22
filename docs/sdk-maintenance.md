# SDK、schema 与本地补丁

升级 Pi SDK、schema、依赖补丁或独立 TS 插件的加载方式前阅读。

## Pi SDK 补丁清单

- Pi SDK 当前固定为 1.9.0，直接依赖 `pi-ai` 同步固定为 1.9.0。
- `patches/@earendil-works%2Fpi-ai@1.9.0.patch` 将 `dist/utils/oauth-page.js` 的本地 OAuth 成功与失败页图标替换为 Pig。图标从 `build/icon.png` 缩至 144×144 后内嵌，显示为 72×72，不依赖外部请求。
- `patches/@earendil-works%2Fpi-coding-agent@1.9.0.patch` 与 `patches/@earendil-works%2Fpi-mcp@1.9.0.patch` 保留六项上游尚未合入的改动：允许自定义 `preamble` 而保留默认 tools/rules/docs；MCP HTTP 传输、OAuth 登录及刷新（含拆入 `@earendil-works/pi-mcp/oauth` 的 `createMcpAuthProvider`／`startMcpSignIn`／`completeMcpSignIn`）统一注入宿主 `fetch`，并等待异步 `openUrl` 以传播打开失败；从包入口导出 `resolveModelScopeFromModels`（含类型声明）；扩展 `ToolDefinition`／`defineTool`／`registerTool` 的参数推导改用 pi-schema 的 `Static`（继续兼容 SDK 内部 TypeBox schema）；jiti 增加 `pi-schema` 与 `pi-schema/formats` 的宿主入口 alias，确保独立 TS 资源可加载；`PromptOptions.beforeStart` 在异步输入/鉴权预检及并发流式复查后、`_startRun` 前同步执行宿主门控，抛出即拒绝，不留下 busy 状态或启动压缩。
- `tests/sdk-preflight-patch.test.ts` 以真实 SDK 阻塞输入/鉴权验证取消后零运行/请求/工具执行。
- 内置功能注册、子 agent 排除和权限来源验证统一用 `src/main/features/registry.ts`（`<inline:<id>>`），不能复制路径实现。
- 升级 SDK 时逐项核对，不能只迁移 preamble 补丁；`tests/sdk-schema-patch.test.ts` 守护原生 schema 的类型推导和脱离项目目录的插件加载。

## 工具 schema 与严格校验

- 项目工具 schema 与严格校验统一使用 `@earendil-works/pi-schema@1.9.0`（直接开发依赖，main 的使用会打入 bundle，插件走 SDK alias）；不再直接依赖 TypeBox，但 SDK 内部仍保留它。
- 原本默认开放的 TypeBox 对象迁移后显式使用 `obj(..., { open: true })`，设置等原本关闭的对象使用 `obj` 默认关闭。
- 扩展 SDK shell schema 时保留原根字段、properties 与 required，只追加可选属性；不能将 TypeBox 的 properties 塞进原生 `obj`，否则旧 optional 标记会失效。
- SDK 默认会转换参数，`settings_update.prepareArguments` 必须用不启用 coercion 的 `compile(...).check(...)` 在转换前严格校验原始写入，不能让字符串转数组等行为放宽设置契约。

## 消息滚动补丁

- `patches/@shadcn%2Freact@0.3.1.patch` 为固定版本的组件补充显式暂停、偏移恢复、
状态读取及显式消息锚定。
- 修改它时同步更新 `tests/message-scroller.test.ts`，
不要在业务组件外另建一套自动滚动状态机。

## 动画可见性补丁

- `patches/bot-avatars@0.2.2.patch` 与 `patches/thinking-orbs@0.3.2.patch` 修复两者的 `IntersectionObserver` 回调只读取 `entries[0]` 的上游缺陷，改为读取批次末项 `entries[entries.length - 1]`；避免 Workspace → Bot 径向展开（`clip-path: circle(0px -> R)`）把 `[false, true]` 合并到同一批次时误停 `rAF` 循环。
- 升级这两个包前核对上游是否已修复，并由 `tests/window-active-animations.test.ts` 守护回归。

## 终端 WebGL 透明渲染补丁

- `patches/@xterm%2Faddon-webgl@0.19.0.patch` 修复透明 glass 窗口下 xterm WebGL 渲染的两处 alpha 合成问题：`GlyphRenderer.ts` 将混合函数改为 `gl.blendFuncSeparate(SRC_ALPHA, ONE_MINUS_SRC_ALPHA, ONE, ONE_MINUS_SRC_ALPHA)` 避免字形覆盖度 alpha 被二次预乘；`RectangleRenderer.ts` 对默认背景色的属性单元格（如 DIM）保留默认背景透明度而非强制 `$a = 1`。
- 该补丁同时包含构建产物 `lib/addon-webgl.js` 与 `lib/addon-webgl.mjs`（因此补丁文件较大）；`@xterm/addon-webgl`、`bot-avatars`、`thinking-orbs` 与其余带补丁依赖一样在 `package.json` 固定精确版本，升级前需核对上游是否已合入修复。

## 身份前缀回归

- preamble 实现见 `src/main/features/persona/preamble.ts`；唯一不包 XML 标签的系统章节由 SDK 补丁放行，`tests/sdk-preamble-patch.test.ts` 守护。不能因升级丢失这项补丁而强制重写整个系统前缀。

## 内置扩展与构建边界

- `tsconfig` 开启 `allowImportingTsExtensions`，部分 vendored 模块（如 `features/web/`）保留 `.ts` 后缀 import。
- 全部内置功能均经 `src/main/features/registry.ts` 以具名 `InlineExtension`（`<inline:<id>>`）随主进程由 `electron-vite` 统一打包，不再走 jiti 磁盘加载或 `extraResources` 拷 TS；`extraResources` 仅保留图标与开源 `LICENSE`。
- sandbox preload 必须独立打成单文件，不能拆出需要本地 `require` 的公共 chunk，详见 [浏览器](browser.md)。
- 包管理、验证命令和测试进程规则统一见根 [AGENTS.md](../AGENTS.md)。
