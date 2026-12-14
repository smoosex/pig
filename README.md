<div align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="src/renderer/src/assets/pig-icon-dark.webp" />
    <source media="(prefers-color-scheme: light)" srcset="src/renderer/src/assets/pig-icon-light.webp" />
    <img src="src/renderer/src/assets/pig-icon-light.webp" width="96" height="96" alt="Pig" />
  </picture>

  <h1>Pig</h1>

  <p>
    <img src="https://img.shields.io/badge/platform-macOS%20%7C%20Windows%20(Linux%20untested)-2f6f5e" alt="Platform: macOS and Windows (Linux untested)" />
    <img src="https://img.shields.io/badge/powered%20by-Pi%20SDK-3b82f6" alt="Powered by Pi SDK" />
    <img src="https://img.shields.io/badge/license-MIT-64748b" alt="License: MIT" />
  </p>

  <p>
    <strong>English</strong> · <a href="README.zh-CN.md">简体中文</a>
  </p>
</div>

> [!NOTE]
> **Platform Support**: Pig is primarily developed and daily-driven on **macOS**, and now supports **Windows** (Windows 10/11, x64 & ARM64) with tested installers and approval-gated permissions (no OS process/network sandbox on Windows). **Linux builds have not been tested yet**—feedback and PRs are welcome.

Pig is a personal agent desktop app built on the Pi SDK. It supports Pi-style traversable session trees while adding a personal Bot mode, persona, mood, two-layer memory, multi-worktree workflows, Interactive UI, sandboxing, and a Kanban board—along with a built-in terminal and browser that agents can interact with directly.

<table>
  <tr>
    <td align="center" width="50%">
      <img src="docs/images/demo_glass.png" alt="Pig in Liquid Glass mode with Interactive UI" />
      <br />
      <sub><strong>Liquid Glass</strong> — Native macOS translucency with inline Interactive UI</sub>
    </td>
    <td align="center" width="50%">
      <img src="docs/images/demo_solid.png" alt="Pig in Solid mode with Interactive UI" />
      <br />
      <sub><strong>Solid</strong> — Crisp opaque surface mode with 8 built-in palettes</sub>
    </td>
  </tr>
</table>

---

## Highlights

### Workspaces, Spaces & Parallel Git Worktrees
- **Project Spaces**: Group local repositories into sidebar spaces and switch workspaces cleanly while preserving each space's active tabs and layout.
- **Git Worktrees**: Spin up isolated managed worktrees per branch so multiple agent sessions can work in parallel on the same repository without stepping on each other.
- **Multi-Tab & Split-Pane Workbench**: Arrange agent sessions, code/image files, live working-tree **Changes** diffs, integrated PTY **Terminals** (`xterm.js` + `node-pty`), and an embedded native **Browser** across tabs and resizable split panes.
- **Session Tree & Bookmarks**: Fork conversations non-destructively from any turn, navigate the session branch tree, and save **Reply Bookmarks** for quick jumps.
- **Rich `@` Context & Inline Annotations**: Reference workspace files, open sessions/terminals/browsers, and Kanban issues in the composer; leave inline review annotations on code files, diffs, or embedded browser elements and send them directly to a session.

<p align="center">
  <img src="docs/images/demo_terminal_browser.png" alt="Split-pane workbench with agent-interactive Browser and Terminal" width="100%" />
  <br />
  <sub>Split-pane workbench: reference open browser and terminal tabs with <code>@</code> so the agent can navigate pages and run shell commands alongside the conversation</sub>
</p>

### Persistent Bot & Cross-Project Kanban
- **Bot (`⌘⇧B` / `Ctrl+Shift+B`)**: A dedicated, single-timeline cross-project assistant. `@mention` opened projects, delegate asynchronous background tasks (running in isolated `bot/<slug>-<id>` worktrees by default for Git writes), receive completion notices while working in any tab, and update supported Pig app settings directly from conversation.
- **Kanban Board (`⌘⇧K` / `Ctrl+Alt+K`)**: Cross-project task board with status columns, search, pasted image attachments, and links back to project sessions and Bot tasks.

<table>
  <tr>
    <td align="center" width="50%">
      <img src="docs/images/demo_bot.png" alt="Persistent Bot stage with @project mention" />
      <br />
      <sub><strong>Personal Bot</strong> — Cross-project timeline with <code>@project</code> mentions</sub>
    </td>
    <td align="center" width="50%">
      <img src="docs/images/demo_kanban.png" alt="Cross-project Kanban board" />
      <br />
      <sub><strong>Kanban Board</strong> — Cross-project task tracking linked to sessions &amp; Bot tasks</sub>
    </td>
  </tr>
</table>

### Sandboxed Permissions & Approvals
Every session runs in one of three permission modes (configurable globally and per session):

| Mode | Behavior |
| --- | --- |
| `default` | Allows non-secret reads and in-workspace writes inside the sandbox. Prompts (`Once` / `This session` / `Deny`) for out-of-workspace writes, credential/Pig-data access, unknown network domains, unsandboxed commands, and destructive or unannotated MCP tools. |
| `read-only` | Blocks all file writes, credential reads, network access, and non-read-only MCP tools with no escalation prompts. |
| `full-access` | Disables routine sandbox and approval gates (destructive safety guards such as dirty/unmerged worktree cleanup still apply). |

Shell commands and file tools run inside [`@anthropic-ai/sandbox-runtime`](https://github.com/anthropics/sandbox-runtime):
- **macOS**: Native Seatbelt sandbox.
- **Linux**: Bubblewrap (`bwrap`), `socat`, and `ripgrep` (`rg`).
- **Windows**: Runs in approval-gated mode without an OS process or network sandbox—built-in file tools enforce path approval (non-secret reads work in `read-only`, writes outside the workspace and listed credential paths prompt in `default`), while shell (`powershell` / `bash`) and background commands prompt per exact command in `default` and are refused in `read-only`.

> Browser tabs, interactive PTY terminals, and external MCP server processes run outside the full-session sandbox.

<p align="center">
  <img src="docs/images/demo_sandbox.png" alt="Inline permission approval card before sending input to an unsandboxed terminal" width="100%" />
  <br />
  <sub>Interactive approval gate: review exact payloads and choose Once, This session, or Deny before unsandboxed actions run</sub>
</p>

### Persona, Mood & Two-Layer Memory
- **Persona (`SOUL.md` & `USER.md`)**: Define assistant tone and stable user context in Settings or via built-in persona tools, with optional 3-axis mood dynamics.
- **Observational Memory**: Automatically distills long threads in the background and proactively compacts older history near context limits so important constraints survive.
- **Long-Term Memory & Dream**: Persistent cross-session Markdown notes (`memory_*` tools) plus manual **Dream** runs to consolidate, deduplicate, audit, and repair notes with reviewable receipts and backups.

<p align="center">
  <img src="docs/images/demo_persona.png" alt="Persona, 3-axis mood sliders, emotion observer, and memory settings" width="100%" />
  <br />
  <sub>Persona &amp; Memory settings: customize SOUL/USER profiles, 3-axis mood dynamics, emotion observer, and two-layer memory</sub>
</p>

### Models, Skills, MCP & Built-in Tools
- **Providers & Custom Gateways**: Built-in OAuth/API-key model providers plus custom OpenAI- and Anthropic-compatible endpoints (`Settings → Providers`).
- **Skills**: Install and manage reusable workflow skills, with opt-in read-only discovery from `~/.claude/skills`, `~/.codex/skills`, and `~/.pi/agent/skills`.
- **MCP Servers**: Local stdio and remote HTTP/OAuth MCP servers with per-session tool toggles and configurable approval policies (`Auto` / `Always ask` / `Never ask`).
- **Built-in Workbench Features**: Code Review, Subagents (with inherited permission ceilings), Web Search & Fetch, managed Background Processes, and inline Interactive Widgets.

### Liquid Glass, Themes & Localization
- **Native Surface Materials**: Switch between native **Liquid Glass** (macOS vibrancy / Windows 11 Mica Alt) and **Solid** mode across Light, Dark, and System appearances.
- **8 Built-in Palettes + Custom Theme JSON**: Includes `Pig` (Default), `Everforest`, `Catppuccin`, `Tokyo Night`, `Gruvbox`, `Nord`, `Rosé Pine`, and `One` (independently selectable for Light and Dark), plus JSON custom theme import.
- **Bilingual UI**: Full English and Simplified Chinese (`en` / `zh-CN`) support, plus a first-run onboarding wizard and Quick Start checklist.

---

## Getting Started

### Prerequisites
- [Bun](https://bun.sh/) (package manager and test runner)
- [Node.js](https://nodejs.org/) 22+ (used by Electron's `postinstall` script)
- Git (optional — Pig opens non-Git folders and degrades gracefully; required for diffs, worktrees, and Git Bash on Windows)
- **Linux (optional, for OS sandboxing)**: `bubblewrap` (`bwrap`), `socat`, and `ripgrep` (`rg`)

### Run in Development

```bash
git clone https://github.com/smoosex/pig.git
cd pig
bun install

# macOS / Linux
env -u PIG_DIR bun run dev

# Windows (PowerShell)
Remove-Item Env:PIG_DIR -ErrorAction SilentlyContinue; bun run dev
```

> **Note on `PIG_DIR`**: Development builds default to `<repo>/.pig`, while packaged builds use `~/.pig`. Unsetting `PIG_DIR` (`env -u PIG_DIR`) prevents a dev session from sharing or overwriting an installed copy's data. Setting `PIG_DIR` explicitly overrides both.

### Verify & Package

```bash
# Typecheck main, renderer, and tests
bun run typecheck

# Run the unit/component test suite
bun run test

# Production bundle
bun run build

# Platform installers (outputs to dist/)
bun run build:mac
bun run build:win
bun run build:linux
```

### Platform Installation & Packaging Notes

#### macOS
- **First launch (unnotarized builds)**: Release `.dmg` builds are not Apple-notarized yet. After dragging `Pig.app` to `/Applications`, if macOS blocks opening it ("damaged" or "unidentified developer"), remove the quarantine attribute once and launch again:

  ```bash
  xattr -cr /Applications/Pig.app
  ```

  (Alternatively, allow it under **System Settings → Privacy & Security**.)
- **Building from source**: `electron-builder.yml` currently sets `mac.identity: pig` for a local signing certificate. To build unsigned without that certificate, pass `-c.mac.identity=null` (`bun run build:mac -- -c.mac.identity=null`) or update `electron-builder.yml`.

#### Windows
- **First launch (unsigned installer)**: Release `.exe` installers (`Pig-<version>-win-x64-setup.exe` and `Pig-<version>-win-arm64-setup.exe`) are not signed with an EV/OV code-signing certificate yet. If Windows SmartScreen displays *"Windows protected your PC"*, click **More info → Run anyway** to proceed.
- **Shell & Git**: Works out of the box using built-in PowerShell even without Git or Git Bash installed; install [Git for Windows](https://git-scm.com/downloads/win) if you want Git diffs, worktrees, or Bash.
- **Building from source**: Run `bun run build:win` (or pass `--x64` / `--arm64` for a specific architecture).

---

## Default Keyboard Shortcuts

All shortcuts are customizable in `Settings → Shortcuts`.

| Action | macOS | Windows / Linux |
| --- | --- | --- |
| Toggle left sidebar | `⌘E` | `Ctrl+E` |
| Toggle right panel (Files / Changes / Annotations) | `⌘⇧E` | `Ctrl+Shift+E` |
| Open Settings | `⌘,` | `Ctrl+,` |
| Add project | `⌘⇧A` | `Ctrl+Shift+A` |
| Toggle Bot | `⌘⇧B` | `Ctrl+Shift+B` |
| Toggle Bot tasks drawer | `⌘⇧T` | `Ctrl+Shift+T` |
| Toggle Kanban board | `⌘⇧K` | `Ctrl+Alt+K` |
| New tab / Close tab | `⌘T` / `⌘W` | `Ctrl+T` / `Ctrl+W` |
| Switch to tab 1–8 / last tab | `⌘1`–`⌘8` / `⌘9` | `Ctrl+1`–`Ctrl+8` / `Ctrl+9` |
| Focus composer | `⌘L` | `Ctrl+L` |
| Save file | `⌘S` | `Ctrl+S` |
| Search Kanban | `⌘F` | `Ctrl+F` |

---

## Architecture & Data Storage

| Path | Responsibility |
| --- | --- |
| `src/shared/` | Cross-process IPC contracts, schemas, shortcuts, and i18n dictionaries (no Electron/React deps) |
| `src/main/` | Electron windows, IPC handlers, Pi SDK runtime, permissions, sandbox workers, and persistence |
| `src/main/features/` | Built-in features (persona, memory, review, web, kanban, widgets, subagents, browser, terminal, processes) |
| `src/preload/` | Strict `contextBridge` whitelist isolating renderer from main |
| `src/renderer/src/` | React 19 UI, Zustand stores, Tiptap composer, message projection, and themes |

All app settings and Pi SDK state (JSONL sessions, provider credentials, custom models, personal skills) are stored under `~/.pig` (dev: `<repo>/.pig`). Pig keeps its SDK state completely isolated from standalone Pi CLI (`~/.pi/agent`) and does not auto-load external Pi CLI packages or extensions.

For deeper references, see the bundled [Pig User Guide](resources/pig-guide.md) and the architecture specifications under [`docs/`](docs/).

---

## Acknowledgments

Pig builds on great open-source foundations and draws inspiration from projects we admire:
- [Pi coding agent SDK](https://github.com/earendil-works/pi) (`@earendil-works/pi-coding-agent`)
- [`@anthropic-ai/sandbox-runtime`](https://github.com/anthropics/sandbox-runtime)
- [`@pierre/diffs`](https://diffs.com)
- Embedded MIT-licensed modules adapted and modified for Pig: [pi-observational-memory](https://github.com/elpapi42/pi-observational-memory) (`src/main/features/memory/LICENSE`) and [pi-review](https://github.com/earendil-works/pi-review) (`src/main/features/review/LICENSE`)
- Design & prompt references: frontend styling inspired by [super.engineering](https://super.engineering); portions of the prompt design inspired by [Alma](https://alma.now)

## License

MIT
