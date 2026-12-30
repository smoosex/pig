# Changelog

**English** · [简体中文](CHANGELOG.zh-CN.md)

All notable user-facing changes to Pig are documented in this file.

## [Unreleased]

## [0.0.16] - 2026-12-30

### Fixed
- **Voice capture stability & waveform rendering**: Batched and downsampled `AudioWorklet` capture off the main thread via zero-copy transferable buffers (~10 messages/sec instead of 375/sec), moved the 16-bar waveform to a dedicated 2D canvas without 20fps React re-renders or React `Activity` layout conflicts, bounded long-utterance preview windows, and cleared MLX cache after final Qwen3-ASR transcriptions to prevent renderer crashes during continuous recording.
- **Window close & crash session recovery**: Released window-owned sessions on window close or renderer crash (and reclaimed stale destroyed-window sessions on reopen), fixing `Session belongs to another window` errors after closing and reopening Pig on macOS, and added rate-limited automatic window reload so renderer crashes never leave an empty transparent or blank window.
- **macOS voice permission shortcut**: Added a one-click **Open System Settings** button on the voice bar that jumps straight to macOS Microphone or Speech Recognition privacy settings when permission is denied.

## [0.0.15] - 2026-12-29

### Added
- **Real-time local voice input (macOS)**: Toggle continuous local speech recognition from Bot or any workspace composer with live 16-bar audio waveform feedback, automatic pause-to-send, and automatic **Steer** follow-ups while the assistant is replying. Supports Pig-managed **Qwen3-ASR 0.6B (MLX)** on Apple Silicon (isolated inside `$PIG_DIR/voice/`) and zero-download **Apple Native on-device speech**, configured under `Settings → General → Real-time Voice Input`.
- **Desktop Remote Gateway & iOS SwiftUI companion**: Added an opt-in encrypted local Remote Gateway (`Settings → Mobile`) with single-use QR pairing, X25519 + AES-256-GCM end-to-end encryption, LAN and Tailscale connectivity, paired-device management, and optional idle-sleep prevention, alongside the native iOS 17+ SwiftUI Bot companion app (`apps/ios/`) supporting real-time chat, inline images/GIFs, task tracking, permission approvals, a searchable scoped model picker with tactile thinking-effort slider, and Light/Dark/Tinted app icons.

## [0.0.14] - 2026-12-29

### Improved
- **Unified top-left mode switcher**: Replaced shifting per-mode header buttons across Workspace, Board, and Bot with a fixed `[Workspace · Board · Bot]` segmented switcher (direct one-way navigation with active-mode highlight and no accidental toggle-back on repeat clicks), followed by each stage's dedicated left-panel button (`Left sidebar`, `Filter drawer`, or `Tasks drawer`).
- **Fluid project space switcher**: Removed layout-reflowing width transitions, per-pixel pointer measurements, and per-dot tooltip portal churn from the sidebar project space strip so hovering across spaces stays smooth and icons remain centered.
- **Pi SDK 1.12, Mermaid 13 & runtime upgrades**: Upgraded the built-in Pi SDK to `1.12.0` (adding Claude Opus/Sonnet 5.6, Gemini Helium, classifier/image model support, and upstream fixes), upgraded Mermaid to `13.0.0`, and refreshed core runtime and UI dependencies (`sandbox-runtime 0.0.84`, `motion 15`, `radix-ui 1.10`, `fontsource 6`).

### Fixed
- **External-agent tab & bookmark persistence after recovery**: Fixed persistent `Invalid open tool tabs` header errors triggered when restarting an empty Codex tab replaces its underlying `externalSessionId`, kept bookmarks valid on recovered tabs, cleared transient save errors on recovery, and aligned the header alert icon sizing and tooltip with adjacent controls.

## [0.0.13] - 2026-12-28

### Added
- **Codex & Claude Code external CLI agents**: Added OpenAI Codex (`codex app-server --stdio`) and Anthropic Claude Code (`stream-json`) alongside Antigravity across GUI/terminal tabs and Bot delegation, with native permission modes (`Default`, `Auto review`, `Skip permissions` for Codex; `Default`, `Accept edits`, `Auto`, `Skip permissions` for Claude Code), live mid-run mode switching, session history browsing, quota display, and built-in browser/terminal `pig-ctl` skills.
- **Settings titlebar & bilingual search**: Added a unified Settings header bar with breadcrumb navigation, cross-platform window control alignment, and instant Chinese/English keyword search across all settings pages.
- **Tab-bar & split-pane drag-to-mention**: Drag browser and terminal tabs directly from the top tab bar or split pane headers into both native and external-agent composers to insert `@[browser:]` / `@[terminal:]` references.

### Improved
- **Readable browser & terminal mentions with visual location**: `@` suggestions and composer chips now show live webpage titles and compact URLs (numbering duplicates `#1 / #2` instead of short UUIDs), sanitized terminal OSC titles and `project / worktree` locations, and `In split` / `Current project` priority badges. Navigating `@` results or hovering a chip highlights the target split pane and top tab, and clicking a chip focuses it.
- **Settings navigation & External Agents layout**: Redesigned `Settings → External Agents` with compact collapsible provider cards, updated the Bot and External Agents navigation icons (and skip-permissions icon), and reordered settings sections for faster access.

### Fixed
- **Bot inline images & GIFs**: Render image and animated GIF attachments directly inline in Bot messages instead of showing placeholder pills.
- **Split external-agent startup & narrow composer toolbar**: Automatically connect visible split external-agent panes on launch instead of stalling in a loading state until clicked, and fixed overlapping controls and hover highlights in narrow composer toolbars.

## [0.0.12] - 2026-12-28

### Added
- **Bot delegation to external CLI agents**: Delegate Bot tasks directly to installed external CLI agents (such as `agy`) by setting a default executor in `Settings → Bot` or choosing an executor, model, thinking effort, or permission override per task, with live progress tracking, mirrored approval cards, lossless permission switching, and session inspection.
- **External agent built-in browser & terminal control**: External CLI agent sessions (GUI mode, terminal mode, and Bot-delegated tasks) can now drive Pig's built-in browser and visible interactive terminal tabs via the session-scoped `pig-ctl` CLI and built-in skills, with independent switches in `Settings → External Agents`, `@[browser:]`/`@[terminal:]` tab mentions, shared takeover/return-to-agent overlays, and mandatory Pig confirmation for `browser_upload`.
- **One-click browser cache cleaner**: Measure and clear Pig's built-in browser disk caches from `Settings → General → Storage & cache` while keeping sign-ins and browsing history intact.

### Improved
- **Custom Windows & Linux window controls**: Replaced Chromium's native `titleBarOverlay` on Windows and Linux with Pig-styled top-right window controls matching Glass and Solid themes.
- **Silent Windows in-app updates**: Verified Windows in-app updates now install silently in the background and automatically relaunch Pig upon completion.

### Fixed
- **External CLI hot upgrades & silent prompt stalls**: Automatically retire stale resident ACP daemons when the external CLI binary upgrades on disk (preserving active sessions while routing new sessions to the updated binary), and recover from silent upstream `session/prompt` stalls via a 90-second first-response watchdog with one automatic retry.

## [0.0.11] - 2026-12-25

### Improved
- **Unified model & thinking picker**: Merged native session model and thinking controls into the same searchable picker used across Bot, external agents, settings, and onboarding, while keeping the per-model remember-effort pin. Thinking effort labels now use the theme primary color everywhere.

### Fixed
- **Anchored popovers & menus**: Automatically close open composer menus, popovers, selects, and tooltips when an approval card hides the composer or a view/sidebar switches, preventing portaled menus from jumping to the top-left corner or stealing focus.
- **Interactive UI sizing**: Properly measure out-of-flow modals and open `<dialog>` overlays inside widget iframes so they expand to fit their content instead of collapsing with tiny scrollbars, and clarified inline HTML layout guidance.
- **Path picker keyboard navigation**: Keep Up/Down arrow selection working after clicking switches or toolbar buttons in the Add Project / path picker dialog, hand focus to the folder list so Enter opens the highlighted item, allow Left arrow to go up from an empty search box, and ignore stationary pointer moves during scrolling.
- **Narrow split panes**: Prevent reply duration labels from wrapping vertically or overflowing the message footer, allow footer actions to wrap cleanly, and compact turn file-change cards so file names and chevrons stay inside the card.
- **Solid-mode list hover**: Keep smooth hover highlights behind list rows in Solid mode so opaque hover backgrounds never cover row text (such as the Long-term Memory file tree).

## [0.0.10] - 2026-12-23

### Added
- **Terminal control**: Glowing edges and a draggable bar show when an agent is using the terminal. Take over, hand it back, or stop the agent without interrupting the shell.
- **Sidebar split views**: Drag a session from the sidebar onto any edge of a pane in the same worktree to split it.
- **Git status in Files**: File names and badges show Git status. Colored dots on folders reveal changes even when collapsed.

### Improved
- **Bot follow-ups**: Continue a task in its original session, add instructions while it runs, or interrupt it to change direction. Bot checks for related projects before creating a new one.
- **Image messages**: Single images and galleries now scale proportionally to give long captions more room.
- **Website**: Explore Pig through bilingual documentation and interactive demos on the homepage.

### Fixed
- **Project spaces**: Projects added from Bot now open in the default space. Existing projects keep their assigned space.
- **Tooltips**: Fixed tooltips that flickered, overlapped, or stayed visible when moving between buttons or switching between the workspace, Bot, and Kanban.
- **Sign-in**: OpenAI sign-in now identifies the app as Pig, and local OAuth callback pages display the Pig icon.

## [0.0.9] - 2026-12-21

### Added
- **Search Input Clear Button**: Added a circular clear button that appears on hover across search fields in dialogs, settings, model pickers, workspace filters, and Kanban.
- **Combined Model Controls**: Combined the Bot composer’s model and thinking-level selectors into one picker.

### Fixed
- **Overlay Tooltip Restoration**: Prevented tooltips from reappearing when overlays restore focus after closing.

## [0.0.8] - 2026-12-18

### Fixed
- **Windows In-App Update Hang**: Removed `SpiderBanner::Show` from `MUI_PAGE_CUSTOMFUNCTION_SHOW` in `build/installer.nsh`, which caused a Win32 cross-thread UI deadlock on `--updated --force-run` updates; Windows in-app updates now display NSIS's native progress window directly, skip all wizard pages, and automatically relaunch Pig on completion.

## [0.0.7] - 2026-12-18

### Added
- **Image Copy Context Menu**: Added a right-click **Copy image** context menu for sent message images (`UserMessageImages`) and returned reply images (assistant image blocks and inline Markdown images across workspace, external agent, and Bot views), with automatic PNG transcoding for clipboard compatibility.

### Fixed
- **Composer Caret After Tab Drops**: Replaced `@dnd-kit`'s stock `PointerSensor` on the tab strip with `TabPointerSensor` so `selectionchange` cleanup detaches synchronously before `onEnd`, fixing the missing caret and unresponsive input after dragging a browser or terminal tab into the composer.
- **Image Preview Switch Jitter**: Derived image dimensions, zoom state, and metadata synchronously per active image, cached loaded sizes, preloaded adjacent gallery images, and matched fallback bounds to `fitScale` so switching gallery images no longer zooms or jumps.

### Changed
- **Removed Obsolete Session Tab Mentions**: Removed session entries from `@` mentions and tab-strip composer drops (keeping browser and terminal references), allowing dragged session tabs over the bottom area to dock as split panes normally.

## [0.0.6] - 2026-12-18

### Added
- **In-App Updates**: Added built-in stable release update checks against GitHub Releases with ETag caching, bilingual release notes, sidebar update pill, General Settings update card, optional version skipping, and user-initiated download with SHA-256 verification via `SHA256SUMS.txt`.
- **Streamlined Platform Update Flows**:
  - **Windows**: In-app updates launch the verified NSIS installer with `--updated --force-run` and custom NSIS hooks (`build/installer.nsh`) that skip all wizard pages, preserve your install scope and custom directory, display a compact progress banner, and automatically relaunch Pig (fresh manual installs keep the full wizard).
  - **macOS**: Cleanly quits Pig before opening the verified DMG to avoid Finder in-use conflicts, then automatically detaches mounted update DMGs and cleans up old installer caches on the next launch from `/Applications`.

### Fixed
- **Quit Confirmation Coverage**: Included running external CLI agents and active Bot main turns in quit and pre-update confirmation prompts so active tasks are not interrupted silently.

## [0.0.5] - 2026-12-18

### Added
- **External CLI Agents (Antigravity `agy`)**: Connect local `agy` sessions directly inside Pig workspaces with lossless switching between the native GUI conversation view and interactive terminal mode (`--resume`).
- **External Agent GUI Parity**:
  - Shared Tiptap composer supporting `@file` and skill chips, long-paste folding, workspace/OS file & image drag-and-drop, and per-tab drafts.
  - Native inline permission approval cards, follow-up message queue with interrupting steer (`Tab`), per-turn token usage & account quota popover, reply bookmarks, desktop completion/approval notifications, and per-turn or tail session forking.
  - Editable workspace tabs (`external-doc`) for out-of-workspace plans and documents linked in external agent replies, with live disk-change reload and allowlisted read/write safety checks.
  - Per-session model and thought-level persistence across reopens, model switches, and terminal mode.
- **Image Preview Enhancements**: Added left/right navigation across images in the same message or Kanban issue, plus compact controls for opening in default app, revealing in file manager, and Save As.

### Improved
- **UI Responsiveness & Performance**: Removed layout-reflow transitions across stage switches, sidebars, menus, and glass/solid surface toggles so structural interactions feel instantaneous.
- **External Agent Startup**: Pre-warm resident ACP daemons in the background during startup and allow queueing prompts while a session is still connecting.
- **Windows External Agent Support**: Added BatBadBut-safe `.cmd`/`.bat` launching, hidden background CLI probes, ConPTY teardown without POSIX signal crashes, full `taskkill /T /F` daemon cleanup, case-insensitive Windows path matching, and live Windows registry `Path` refresh on re-detect.

### Fixed
- **External Agent Streaming & Terminal Stalls**: Fixed parked xterm DOM renderer stalls that could freeze the UI during streaming, and kept the running indicator visible during mid-turn progress and background waits.
- **Bot Mode**: Fixed rendering local images from unopened projects without jumping to an empty workspace, and surfaced Pi assistant errors instead of falling back to silent turns.
- **Chat & Sidebar**: Fixed extra bottom spacer inflation when jumping to final turns via bookmarks, portaled project drag overlays to `document.body` to eliminate drag offset, and fixed popover anchor positioning.

## [0.0.4] - 2026-12-15

### Added
- **Unified Memory Viewer**: Redesigned session memory inspection into a unified dialog.
- **Browser Automation HUD**: Added an in-page control HUD and accelerated agent browser automation.
- **Kanban Stage & Actions**: Promoted the Kanban board to a full-window stage with a delete action in the issue context menu.
- **Project Governance**: Added MIT `LICENSE` and `SECURITY.md` policy.

### Improved
- **Website**: Auto-detected default language and recommended installers by visitor OS and CPU architecture.

### Fixed
- **Website**: Set explicit SVG icon dimensions for consistent Chromium flex layout rendering.

## [0.0.3] - 2026-12-14

### Added
- **Windows Support & CI Builds**: Added Windows x64 and ARM64 NSIS installers with custom installer branding and leaner packaging.
- **Windows Window Chrome**: Added native `titleBarOverlay` and non-macOS header insets.

### Improved
- **Windows Glass & Permissions**: Switched Windows translucent surface to Mica Alt, centered the onboarding header, and refined approval-gated permission mode and shell grants on Windows.

### Fixed
- **Missing Tool Resilience**: Degraded gracefully on systems without Git or Windows Bash installed.

## [0.0.2] - 2026-12-11

### Added
- **Persona Mood Feedback**: Reflected mood shifts on the Bot avatar with a whisper bubble.
- **Pinned File Tabs**: Persisted pinned workspace file tabs across restarts.
- **Website**: Added the interactive Pig desktop homepage and GitHub Pages deployment workflow.

### Fixed
- **Startup Restoration**: Captured 5+ split panes and file views accurately in startup restoration blueprints.
- **Chat Layout**: Matched paired user text bubble width to attached image galleries.

## [0.0.1] - 2026-12-11

### Added
- **Initial Release**: Personal agent desktop app built on the Pi SDK featuring traversable session trees, multi-worktree workspaces, Bot mode, persona & mood, two-layer long-term memory, Kanban board, Interactive UI widgets, permission sandboxing, and agent-controllable built-in terminal and browser.

[Unreleased]: https://github.com/smoosex/pig/compare/v0.0.16...HEAD
[0.0.16]: https://github.com/smoosex/pig/compare/v0.0.15...v0.0.16
[0.0.15]: https://github.com/smoosex/pig/compare/v0.0.14...v0.0.15
[0.0.14]: https://github.com/smoosex/pig/compare/v0.0.13...v0.0.14
[0.0.13]: https://github.com/smoosex/pig/compare/v0.0.12...v0.0.13
[0.0.12]: https://github.com/smoosex/pig/compare/v0.0.11...v0.0.12
[0.0.11]: https://github.com/smoosex/pig/compare/v0.0.10...v0.0.11
[0.0.10]: https://github.com/smoosex/pig/compare/v0.0.9...v0.0.10
[0.0.9]: https://github.com/smoosex/pig/compare/v0.0.8...v0.0.9
[0.0.8]: https://github.com/smoosex/pig/compare/v0.0.7...v0.0.8
[0.0.7]: https://github.com/smoosex/pig/compare/v0.0.6...v0.0.7
[0.0.6]: https://github.com/smoosex/pig/compare/v0.0.5...v0.0.6
[0.0.5]: https://github.com/smoosex/pig/compare/v0.0.4...v0.0.5
[0.0.4]: https://github.com/smoosex/pig/compare/v0.0.3...v0.0.4
[0.0.3]: https://github.com/smoosex/pig/compare/v0.0.2...v0.0.3
[0.0.2]: https://github.com/smoosex/pig/compare/v0.0.1...v0.0.2
[0.0.1]: https://github.com/smoosex/pig/releases/tag/v0.0.1
