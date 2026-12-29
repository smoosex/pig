# Pig User Guide

Reference for answering questions about Pig itself—its workspace features, Bot surface, themes, permissions, persona & memory, Skills/MCP, shortcuts, and data storage.

## 1. Workspaces, Bot & Kanban

- **Project Workspaces**: Add local project directories (sidebar Add Project button / `Mod+Shift+A`) and organize them into sidebar **Project Spaces**. Each Git repository supports parallel **Git Worktrees** so multiple branches and agent sessions can run side by side without stepping on each other.
- **Tabs & Split Panes**: Inside a project workspace you can open multiple chat sessions, code files, a **Changes** diff view, integrated **Terminals**, and an embedded **Browser**, arranged into tabs or split panes. Drag a session from the left sidebar onto a pane in the same worktree to split it left, right, above, or below. Sessions support branching via the session tree and saving **Reply Bookmarks**.
- **Bot**: Pig's persistent, cross-project single-timeline surface (top-bar orb button / `Mod+Shift+B`). You can `@mention` opened projects, delegate background tasks (which default to isolated `bot/<slug>-<id>` worktrees for Git writes unless explicitly run in place), receive completion notices even while working in a project tab, and directly adjust supported app preferences (`Settings → Bot` configures avatar style, default task executor — Pig's built-in engine or an installed external CLI agent such as `agy` — and default execution model). You can also ask Bot to run any individual task with a specific installed external CLI agent.
- **Add project & view**: New projects added from Bot open in the default space. Projects already assigned to a space stay there. Manually adding a project from the sidebar still uses the active space.
- **Bot follow-ups**: Reply to a task or name the topic to continue in its original session. You can add instructions while work is running or ask Bot to stop and change direction. Stopping does not undo completed actions, and chat replies do not replace permission approvals. Bot checks for related projects before creating a folder; it does not merge older folders or sessions.
- **Surface Capability Boundary**: Direct app-settings changes (`settings` tools: theme, language, notifications, shortcuts, defaults, MCP/Skills toggles, etc.) and cross-project background task delegation are **Bot-only**. Workspace sessions do not have `settings` or `bot_*` tools; when a user in a workspace asks to change app settings, direct them to the relevant Settings page (optionally with a `show_widget` `open_settings` card) or to the top-bar Bot surface instead of searching for `settings` tools or editing `~/.pig`.
- **Kanban Board**: Full-window cross-project task board (`⌘⇧K` on macOS, `Ctrl+Alt+K` elsewhere) with status columns, slide-over filters (project, priority, status, labels), search (`Mod+F`), pasted images, and links to sessions or Bot tasks.

## 2. Built-in Workbench Features

- **Files**: The file tree and search results show Git status beside each changed file (M modified, A added, U untracked, R renamed, ! conflicted). A dot marks folders with changes, including deletions. Open **Changes** to see deleted files.
- **Changes Diff & Code Review**: Inspect live working-tree diffs, leave inline review comments, and run code review (`Settings → General → Review`).
- **Terminal & Background Processes**: Built-in PTY terminal tabs plus managed non-interactive background processes with exit notifications. While an agent controls a terminal during a turn, glowing edges and a draggable bar indicate control. You can still type. **Take over** pauses terminal tools and cancels pending input. **Return to agent** asks the session to read the screen and continue. **Stop** on the bar stops the agent and releases control without sending Ctrl+C. Stopping in chat keeps the pairing; use the Bot icon between turns to release it.
- **Embedded Browser**: Native browser tabs with DevTools and element/text annotation pins that attach directly to your prompt. View and clear built-in browser web/script caches in one click under `Settings → General → Storage & cache` without clearing sign-ins or history.
- **Interactive Widgets**: Structured cards (forms, choices, tables, direct settings links) rendered inline inside conversations.
- **Web Search & Fetch**: Built-in web search/fetch providers configured in `Settings → General → Web`.
- **Subagents**: Delegate focused read/analysis subtasks with inherited permission ceilings (`Settings → General → Subagents`).
- **Real-time Local Voice (`Settings → General → Real-time Voice Input`, macOS)**: Toggle continuous microphone input from Bot or any workspace composer. Supports **Qwen3-ASR 0.6B (MLX)** managed inside `$PIG_DIR/voice/` and zero-download **Apple Native on-device speech**. Speech pauses auto-send and automatically dispatch as **Steer** while the assistant is replying.
- **Mobile Companion (`Settings → Mobile`)**: Opt-in local Remote Gateway for the Pig iOS companion app with single-use QR code pairing, X25519 + AES-256-GCM end-to-end encryption, paired-device revocation, optional idle-sleep prevention, and mirrored Bot chat, task tracking, and permission approvals over LAN or Tailscale.

## 3. Providers, Models, Skills & MCP

- **Models & Providers (`Settings → Providers`)**: Connect built-in OAuth/API-key providers or configure custom OpenAI/Anthropic-compatible gateways (`models.json` inside Pig's isolated agent directory). Default model and thinking level are set in `Settings → General` or per session in the composer.
- **Skills (`Settings → Skills`)**: Install, toggle, or inspect reusable workflow skills. External agent skill directories (`~/.claude/skills`, `~/.codex/skills`, `~/.pi/agent/skills`) are opt-in and read-only.
- **MCP Servers (`Settings → MCP`)**: Connect local stdio or remote HTTP/OAuth MCP servers, toggle tools per session, and configure per-server approval rules (Auto by tool annotations, Always ask, or Never ask).
- **External CLI Agents (`Settings → External Agents`)**: Launch local external CLI coding agents (Antigravity `agy`, OpenAI Codex `codex`, and Anthropic Claude Code `claude`) directly inside a project workspace from the `+` tab menu. External agent tabs appear in the project sidebar with their own provider icon, default to an isolated capability-driven **GUI** view using the agent's own models, thinking levels, permission modes, slash commands/skills, and MCP servers, and can switch losslessly between **GUI** and native **Terminal** mode on the same session when idle. Pig exposes its built-in browser and visible interactive terminal tabs per session (including Bot-delegated external tasks) through the isolated `pig-ctl` CLI and built-in skills (toggleable independently per provider in `Settings → External Agents`, enabled by default), with `@[browser:]`/`@[terminal:]` tab mentions, shared takeover/return-to-agent overlays, and mandatory Pig confirmation for `browser_upload` in GUI mode. Credentials, quotas, and sandboxes remain managed by the external CLI itself.
- **No Pi CLI Packages/Extensions**: Pig runs on the Pi SDK internally, but ignores standalone Pi CLI packages (`pi install`) and custom Pi CLI extensions; Pig's built-in features and MCP servers are managed through Pig's own UI.

## 4. Permissions & Sandbox (`Settings → Permissions`)

Each session runs in one of three permission modes (default set globally, overridable per session):

- **`default`**: Reads of non-secret paths are allowed; file writes outside the active workspace, access to credential/Pig-data paths, unknown network domains, unsandboxed shell commands, and destructive or unannotated MCP tools prompt for approval (`Once`, `This session`, or `Deny` with an optional reason).
- **`read-only`**: Denies all file writes, credential/Pig-data reads, network access, and non-read-only MCP tools with no escalation prompts.
- **`full-access`**: Runs without sandbox or routine approval gates (safety guards such as confirming dirty/unmerged worktree cleanup in Bot still apply).

Shell commands and file tools execute inside `@anthropic-ai/sandbox-runtime` on macOS (Seatbelt) and Linux (`bwrap`, `socat`, `rg`). Windows has no OS process or network sandbox and runs in approval-gated mode: built-in file tools enforce path approval (non-secret reading works in `read-only`, writes outside the workspace and credential paths prompt in `default`), while shell and background commands prompt per exact command in `default` and are refused in `read-only`. Pig's data directory and common credential stores are protected from reading and writing. Browser, terminal, and MCP server processes run outside the full-session sandbox.

## 5. Persona & Two-Layer Memory (`Settings → Persona & Memory`)

- **Persona (`SOUL.md` & `USER.md`)**: `SOUL.md` defines tone/character and `USER.md` records stable user context. Edit them via Settings or the `persona_soul` / `persona_user` tools.
- **Mood**: Optional 3-axis mood state (pleasantness, activation, energy) subtly colors phrasing while keeping technical accuracy locked; supports automatic drift and an optional emotion observer model.
- **Session Memory (Observational Memory)**: Automatically distills long threads into background observation notes and compacts older history near the context limit so key constraints stay intact.
- **Long-Term Memory & Dream**: Cross-session Markdown notes managed through `memory_*` tools. Run **Dream** manually to organize, deduplicate, audit, or repair notes with reviewable receipts and backups.

## 6. Themes & Custom Theme JSON (`Settings → Theme`)

- **Appearance & Material**: Choose `System`, `Light`, or `Dark`, plus `Liquid Glass` (native vibrancy/acrylic where supported) or `Solid`.
- **8 Built-in Palettes** (light and dark palettes can be picked independently):
  - `pig` (Default — porcelain & pine-emerald jade)
  - `everforest` (Everforest)
  - `catppuccin` (Catppuccin Latte / Mocha)
  - `tokyo-night` (Tokyo Night Day / Tokyo Night)
  - `gruvbox` (Gruvbox Light / Dark)
  - `nord` (Nord Light / Dark)
  - `rose-pine` (Rosé Pine Dawn / Rosé Pine)
  - `one` (One Light / One Dark)
- **Custom Theme JSON (`schemaVersion: 1`)**: Import in `Settings → Theme` (up to 64 custom themes, max 256 KB per file; supports `light` only, `dark` only, or both):
  - Top-level fields: `schemaVersion: 1` (required), `name` (required), `id` (optional slug matching `/^[a-z0-9][a-z0-9-]{0,47}$/`), `author`, `description`, `light`, `dark` (at least one variant required).
  - Required `#rrggbb` hex fields per variant: `background`, `foreground`, `card`, `primary`.
  - Optional `#rrggbb` shorthand fields per variant: `mutedForeground`, `border`, `input`, `sidebar`, `accent`, `destructive`, `success`, `warning`, `info`.
  - Optional `tokens` map for fine-grained `#rrggbb` overrides across the 78 allowlisted tokens (including `chat-background`, `composer-background`, `user-message-background`, `user-message-foreground`, `tab-bar-background`, `tab-active-background`, `code-background`, `inline-code-background`, `code-foreground`, `code-border`, `link`, `selection-background`, `chart-1`..`chart-7`, and `terminal-foreground`, `terminal-cursor`, `terminal-selection`, `terminal-black`..`terminal-bright-white`).
  - Unspecified tokens are derived automatically with contrast protection; `--glass-*` translucency tokens are neutral and cannot be overridden.

Minimal valid example:

```json
{
  "schemaVersion": 1,
  "id": "ocean-breeze",
  "name": "Ocean Breeze",
  "light": {
    "background": "#e6eef5",
    "foreground": "#1e293b",
    "card": "#f8fafc",
    "primary": "#0369a1"
  },
  "dark": {
    "background": "#0f172a",
    "foreground": "#e2e8f0",
    "card": "#1e293b",
    "primary": "#38bdf8"
  }
}
```

## 7. Default Keyboard Shortcuts (`Settings → Shortcuts`)

`Mod` is `⌘` on macOS and `Ctrl` on Windows/Linux. All bindings are customizable in `Settings → Shortcuts`.

| Action | macOS | Windows / Linux |
| --- | --- | --- |
| Toggle left sidebar | `⌘E` | `Ctrl+E` |
| Toggle right panel | `⌘⇧E` | `Ctrl+Shift+E` |
| Open Settings | `⌘,` | `Ctrl+,` |
| Add project | `⌘⇧A` | `Ctrl+Shift+A` |
| Toggle Bot | `⌘⇧B` | `Ctrl+Shift+B` |
| Toggle Bot tasks drawer | `⌘⇧T` | `Ctrl+Shift+T` |
| Toggle Kanban board | `⌘⇧K` | `Ctrl+Alt+K` |
| New tab / Close tab | `⌘T` / `⌘W` | `Ctrl+T` / `Ctrl+W` |
| Jump to tab 1–8 / last tab | `⌘1`–`⌘8` / `⌘9` | `Ctrl+1`–`Ctrl+8` / `Ctrl+9` |
| Focus composer | `⌘L` | `Ctrl+L` |
| Save file | `⌘S` | `Ctrl+S` |
| Search Kanban | `⌘F` | `Ctrl+F` |
| Clear terminal | `⌘K` | `Ctrl+Shift+K` |
| Select all in terminal | `⌘A` | *(unbound)* |
| Add current folder in project picker | `⌘↩` | `Ctrl+Enter` |

## 8. Data Storage & Onboarding

- **Data directory**: Packaged Pig stores all app and isolated SDK agent state under `~/.pig` (dev builds use `<repo>/.pig`; the `PIG_DIR` environment variable takes precedence). Pig does not share `~/.pi/agent` with the standalone Pi CLI.
- **Do not hand-edit managed files**: Manage settings, providers, themes, MCP, skills, permissions, persona, memory, and kanban through Pig's UI or dedicated built-in tools.
- **Reopening Onboarding**: Re-launch the setup wizard or restore the sidebar Quick Start checklist anytime from `Settings → General`.
- **Software Updates**: Pig checks for new stable GitHub Releases in the background (configurable in `Settings → General → Software Updates`), displays bilingual release notes in-app before downloading, verifies installer downloads against `SHA256SUMS.txt`, and opens the verified `.dmg` on macOS or installs silently in the background on Windows before relaunching automatically.
