<div align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="src/renderer/src/assets/pig-icon-dark.webp" />
    <source media="(prefers-color-scheme: light)" srcset="src/renderer/src/assets/pig-icon-light.webp" />
    <img src="src/renderer/src/assets/pig-icon-light.webp" width="96" height="96" alt="Pig" />
  </picture>

  <h1>Pig</h1>

  <p>
    <img src="https://img.shields.io/badge/platform-macOS%20%7C%20Windows%20(Linux%20untested)-2f6f5e" alt="Platform: macOS 与 Windows (Linux 未测试)" />
    <img src="https://img.shields.io/badge/powered%20by-Pi%20SDK-3b82f6" alt="Powered by Pi SDK" />
    <img src="https://img.shields.io/badge/license-MIT-64748b" alt="License: MIT" />
  </p>

  <p>
    <a href="README.md">English</a> · <strong>简体中文</strong>
  </p>
</div>

> [!NOTE]
> **平台支持说明**：Pig 主力开发与日常使用环境为 **macOS**，现已支持并提供 **Windows**（Windows 10/11，x64 与 ARM64）安装包（权限采用路径与命令审批门控，无系统级进程/网络沙箱）。**Linux 版本尚未经过测试**，欢迎反馈或提交 PR。

Pig 是一个底层基于 Pi SDK 开发的个人 Agent 桌面应用，支持类似 Pi 的可回顾会话树，同时添加了个人 Bot 模式、人格、心情、双层记忆、多 Worktree、Interactive UI、沙箱、看板等功能，并内置了 Agent 可交互的终端和浏览器。

<table>
  <tr>
    <td align="center" width="50%">
      <img src="docs/images/demo_glass.png" alt="Liquid Glass 材质与内嵌 Interactive UI" />
      <br />
      <sub><strong>Liquid Glass</strong> — macOS 原生液态玻璃材质与内嵌 Interactive UI</sub>
    </td>
    <td align="center" width="50%">
      <img src="docs/images/demo_solid.png" alt="Solid 实色材质与内嵌 Interactive UI" />
      <br />
      <sub><strong>Solid</strong> — 清爽实色模式，支持 8 套内置配色与自定义主题</sub>
    </td>
  </tr>
</table>

---

## 核心特性

### 多项目空间与并行 Git Worktree
- **项目空间（Spaces）**：在左侧栏按空间分组管理本地仓库，切换空间时自动保留各空间的活动标签与布局。
- **并行 Git Worktree**：按分支创建隔离的托管 Worktree，让多个 Agent 会话在同一仓库并行推进，互不干扰工作区改动。
- **多标签与分屏工作台**：在标签条与可拖拽分屏中自由组合会话、代码／图片文件、实时工作树 **变更（Changes）** Diff、集成 PTY **终端**（`xterm.js` + `node-pty`）以及内置原生 **浏览器**。
- **会话分支树与回复书签**：从任意一轮无损分叉对话、在会话树中切换分支，并为重要回复保存书签以便快速跳转。
- **丰富 `@` 引用与行内标注**：在输入框中直接引用工作区文件、已打开的会话／终端／浏览器标签及看板事项；支持在代码文件、Diff 或内置浏览器页面上做行内标注并一键发送给会话。

<p align="center">
  <img src="docs/images/demo_terminal_browser.png" alt="分屏工作台：会话 + Agent 可交互浏览器与终端" width="100%" />
  <br />
  <sub>分屏工作台：通过 <code>@</code> 引用已打开的浏览器与终端标签，让 Agent 直接操作页面和执行终端命令</sub>
</p>

### 常驻 Bot 与跨项目看板
- **Bot（`⌘⇧B` / `Ctrl+Shift+B`）**：独立的单时间线跨项目助手。支持 `@` 提及已打开项目、将异步后台任务委派至隔离的 `bot/<slug>-<id>` Worktree（默认写任务隔离执行）、在工作区其他页面实时接收完成通知，并可直接通过对话调整 Pig 应用设置。
- **看板（`⌘⇧K` / `Ctrl+Alt+K`）**：跨项目任务看板，支持状态列、快速搜索、粘贴图片附件，并与项目会话及 Bot 任务双向关联。

<table>
  <tr>
    <td align="center" width="50%">
      <img src="docs/images/demo_bot.png" alt="个人 Bot 模式与 @项目 提及" />
      <br />
      <sub><strong>个人 Bot 模式</strong> — 跨项目单时间线，支持 <code>@项目</code> 直接调度</sub>
    </td>
    <td align="center" width="50%">
      <img src="docs/images/demo_kanban.png" alt="跨项目看板界面" />
      <br />
      <sub><strong>跨项目看板</strong> — 与工作区会话及 Bot 后台任务双向关联</sub>
    </td>
  </tr>
</table>

### 权限模式与沙箱隔离
每个会话独立运行于以下三种权限模式之一（支持全局默认与单会话覆盖）：

| 模式 | 行为说明 |
| --- | --- |
| `default` | 沙箱内放行非敏感读取与当前工作区写入；涉及工作区外写入、凭据／Pig 数据目录访问、未知网络域名、无沙箱命令以及破坏性或未标注只读的 MCP 工具时，弹窗审批（仅一次 / 本会话 / 拒绝）。 |
| `read-only` | 拒绝所有文件写入、凭据读取、网络访问及非只读 MCP 工具，不提供提权确认。 |
| `full-access` | 关闭常规沙箱与审批门控（Bot 清理含未提交或未合并改动的 Worktree 等安全确认仍会保留）。 |

命令执行与文件工具运行在 [`@anthropic-ai/sandbox-runtime`](https://github.com/anthropics/sandbox-runtime) 沙箱内：
- **macOS**：原生 Seatbelt 沙箱。
- **Linux**：依赖 Bubblewrap（`bwrap`）、`socat` 与 `ripgrep`（`rg`）。
- **Windows**：暂不提供系统级进程与网络沙箱，采用审批门控模式——内置文件工具按路径审批（`read-only` 可读取非敏感文件，`default` 在工作区外写入或读取常见凭据时询问），Shell（`powershell` / `bash`）与后台命令在 `default` 模式下按完整命令独立审批，在 `read-only` 模式下拒绝。

> 说明：内置浏览器标签页、交互式 PTY 终端及外部 MCP 服务进程运行在全会话沙箱之外。

<p align="center">
  <img src="docs/images/demo_sandbox.png" alt="向沙箱外终端发送输入前的权限审批卡片" width="100%" />
  <br />
  <sub>行内权限审批：执行沙箱外操作前清晰展示实际内容，支持本次允许、本会话允许或带原因拒绝</sub>
</p>

### 人格、心情与双层记忆
- **人格（`SOUL.md` & `USER.md`）**：可在设置或通过内置人格工具维护助手风格与稳定用户背景，支持可选的三轴心情动态变化。
- **观测记忆（Observational Memory）**：在后台自动提炼长对话要点，并在接近上下文上限时主动压缩早期历史，保住关键约束。
- **长期记忆与 Dream**：通过 `memory_*` 工具维护跨会话 Markdown 笔记，并可手动运行 **Dream** 执行归类、去重、体检与修复（附带可审查回执与备份）。

<p align="center">
  <img src="docs/images/demo_persona.png" alt="人格、三轴心情、情绪观察员与双层记忆设置界面" width="100%" />
  <br />
  <sub>人格与记忆设置：配置灵魂／关于你、三轴心情与情绪观察员，统一管理会话记忆与长期记忆</sub>
</p>

### 模型、Skills、MCP 与内置工作台能力
- **多模型供应商与自定义网关**：支持内置 OAuth / API Key 供应商，以及自定义 OpenAI / Anthropic 兼容接口（`设置 → 供应商`）。
- **Skills**：安装并管理可复用工作流技能，支持按需只读发现 `~/.claude/skills`、`~/.codex/skills` 与 `~/.pi/agent/skills`。
- **MCP 服务**：支持本地 stdio 与远程 HTTP / OAuth MCP 服务，支持按会话开关工具及按服务配置审批策略（按工具标注自动判断 / 总是询问 / 不再询问）。
- **内置功能模块**：代码 Review、子 Agent（继承父会话权限上限）、网页搜索与抓取、托管非交互后台进程，以及会话内嵌交互式 Widgets。

### Liquid Glass、主题系统与双语界面
- **原生窗口材质**：支持原生 **Liquid Glass**（macOS 原生磨砂／Windows 11 Mica Alt）与 **Solid（实色）** 切换，适配浅色、深色与跟随系统。
- **8 套内置配色 + 自定义主题 JSON**：内置 `Pig`（默认）、`Everforest`、`Catppuccin`、`Tokyo Night`、`Gruvbox`、`Nord`、`Rosé Pine`、`One`（浅色与深色可分别挑选），并支持导入自定义 JSON 主题。
- **中英双语与新手引导**：完整支持简体中文与英文（`zh-CN` / `en`），内置首次安装引导向导与侧栏快速上手清单。

---

## 快速开始

### 环境要求
- [Bun](https://bun.sh/)（包管理与测试运行器）
- [Node.js](https://nodejs.org/) 22+（Electron `postinstall` 脚本需要）
- Git（可选：无 Git 时可正常打开普通目录并自动降级；使用变更 Diff、Worktree 或 Windows Git Bash 时需要）
- **Linux（可选，用于开启系统级沙箱）**：`bubblewrap`（`bwrap`）、`socat`、`ripgrep`（`rg`）

### 本地开发运行

```bash
git clone https://github.com/smoosex/pig.git
cd pig
bun install

# macOS / Linux
env -u PIG_DIR bun run dev

# Windows (PowerShell)
Remove-Item Env:PIG_DIR -ErrorAction SilentlyContinue; bun run dev
```

> **关于 `PIG_DIR`**：开发模式默认将数据写入 `<repo>/.pig`，打包安装版默认写入 `~/.pig`。启动前摘掉继承的 `PIG_DIR`（`env -u PIG_DIR`）可避免与安装版共用并互相覆盖数据；显式传入 `PIG_DIR` 时优先级最高。

### 检查、测试与打包

```bash
# 类型检查（main / renderer / tests）
bun run typecheck

# 运行单元与组件测试套件
bun run test

# 构建生产产物
bun run build

# 打包各平台安装包（输出到 dist/）
bun run build:mac
bun run build:win
bun run build:linux
```

### 各平台安装与打包说明

#### macOS
- **首次打开未公证安装包**：目前发行的 `.dmg` 安装包未经过 Apple 公证。将 `Pig.app` 拖入 `/Applications` 后，如遇 macOS 提示“已损坏”或“无法验证开发者”，在终端执行一次以下命令清除隔离属性即可打开：

  ```bash
  xattr -cr /Applications/Pig.app
  ```

  （也可前往 **系统设置 → 隐私与安全性** 手动点击“仍要打开”。）
- **从源码打包**：`electron-builder.yml` 中 `mac.identity` 当前指向本地签名证书名 `pig`。本地无此证书构建时，可传入 `-c.mac.identity=null`（`bun run build:mac -- -c.mac.identity=null`）跳过签名，或按需修改 `electron-builder.yml`。

#### Windows
- **首次运行未签名安装包**：目前发行的 `.exe` 安装包（`Pig-<version>-win-x64-setup.exe`、`Pig-<version>-win-arm64-setup.exe`）尚未购买代码签名证书。如遇 Windows SmartScreen 提示“Windows 已保护你的电脑”，点击 **更多信息 → 仍要运行** 即可正常安装。
- **Shell 与 Git**：未安装 Git 或 Git Bash 时默认自动使用内置 PowerShell；如需 Git 变更对比、Worktree 或 Bash，安装 [Git for Windows](https://git-scm.com/downloads/win) 即可。
- **从源码打包**：运行 `bun run build:win`（也可附加 `--x64` 或 `--arm64` 指定架构）。

---

## 默认快捷键

所有快捷键均可在 `设置 → 快捷键` 中自定义。

| 操作 | macOS | Windows / Linux |
| --- | --- | --- |
| 切换左侧边栏 | `⌘E` | `Ctrl+E` |
| 切换右侧面板（文件 / 变更 / 标注） | `⌘⇧E` | `Ctrl+Shift+E` |
| 打开设置 | `⌘,` | `Ctrl+,` |
| 添加项目 | `⌘⇧A` | `Ctrl+Shift+A` |
| 切换 Bot | `⌘⇧B` | `Ctrl+Shift+B` |
| 切换 Bot 任务抽屉 | `⌘⇧T` | `Ctrl+Shift+T` |
| 切换看板 | `⌘⇧K` | `Ctrl+Alt+K` |
| 新建标签 / 关闭标签 | `⌘T` / `⌘W` | `Ctrl+T` / `Ctrl+W` |
| 切换至标签 1–8 / 最后一个标签 | `⌘1`–`⌘8` / `⌘9` | `Ctrl+1`–`Ctrl+8` / `Ctrl+9` |
| 聚焦输入框 | `⌘L` | `Ctrl+L` |
| 保存文件 | `⌘S` | `Ctrl+S` |
| 搜索看板 | `⌘F` | `Ctrl+F` |

---

## 项目结构与数据隔离

| 目录 | 职责 |
| --- | --- |
| `src/shared/` | 跨进程 IPC 契约、Schema、快捷键定义与中英文 i18n（不依赖 Electron / React） |
| `src/main/` | Electron 窗口、IPC 处理器、Pi SDK 运行时、权限、沙箱 Worker 与持久化 |
| `src/main/features/` | 内置功能模块（人格、记忆、Review、Web、看板、Widgets、子 Agent、浏览器、终端、后台进程） |
| `src/preload/` | 严格 `contextBridge` 白名单，隔离 renderer 与 main |
| `src/renderer/src/` | React 19 界面、Zustand 状态库、Tiptap 输入框、消息投影与主题系统 |

所有应用设置与 Pi SDK 状态（JSONL 会话记录、登录凭据、自定义模型、个人 Skills）全部独立存放在 `~/.pig`（开发模式为 `<repo>/.pig`），不与独立 Pi CLI（`~/.pi/agent`）共用目录，也不自动加载外部 Pi CLI packages 或 extensions。

更多使用说明与模块设计规范见 [Pig 使用指南](resources/pig-guide.md) 与 [`docs/`](docs/) 目录。

---

## 致谢

Pig 依托以下优秀开源项目构建，并在设计与提示词方面参考了优秀项目：
- [Pi coding agent SDK](https://github.com/earendil-works/pi)（`@earendil-works/pi-coding-agent`）
- [`@anthropic-ai/sandbox-runtime`](https://github.com/anthropics/sandbox-runtime)
- [`@pierre/diffs`](https://diffs.com)
- 基于以下 MIT 协议项目进行了深度改动与桌面端适配：[pi-observational-memory](https://github.com/elpapi42/pi-observational-memory)（`src/main/features/memory/LICENSE`）、[pi-review](https://github.com/earendil-works/pi-review)（`src/main/features/review/LICENSE`）
- 设计与提示词参考：前端样式参考了 [super.engineering](https://super.engineering)，部分提示词设计参考了 [Alma](https://alma.now)

## 开源协议

MIT
