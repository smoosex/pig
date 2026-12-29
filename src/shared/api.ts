/**
 * Serializable contracts shared by main, preload, and renderer.
 * SDK objects stay in main; only these data shapes cross the IPC boundary.
 */
import type { Locale, LocaleSetting } from './i18n'
import type { ToolSettingsApi } from './tool-settings'
import type { SkillsApi } from './skills'
import type { SessionCapabilitiesApi } from './session-capabilities'
import type { SubagentAppearance } from './subagent-appearance'
import type { SavedSplitLayout } from './split-layout'
import type { ShortcutOverrides, ShortcutPatch } from './shortcuts'
import type { SettingsEventsApi, SettingsReply } from './settings'
import type { QuitApi } from './quit'
import type { BookmarksApi } from './bookmarks'
import type { SessionAgentUiApi } from './session-agent'
import type { BotApi } from './bot'
import type { KanbanApi } from './kanban'
import type { ProjectSpacesApi } from './project-spaces'
import type { CustomModelsApi } from './custom-models'
import type { CustomPaletteId, CustomThemeRecord, PaletteId } from './themes'
import type { WidgetTurnCard } from './widgets'
import type { ExternalAgentProviderId, ExternalAgentsApi, ExternalAgentViewMode } from './external-agents'
import type { RemoteApi } from './remote-protocol'
import type { UpdaterApi } from './updater'
import type { VoiceApi } from './voice'
export type * from './bot'
export type * from './external-agents'
export type * from './remote-protocol'
export type * from './updater'
export type * from './voice'
export type * from './widgets'
export type * from './kanban'
export type * from './project-spaces'
export type * from './custom-models'
export type * from './themes'
export type * from './session-capabilities'
export type * from './tool-settings'
export type * from './skills'
import type {
  PastedTextAttachment,
  PastedTextAttachmentInput,
  PastedTextDisplaySegment
} from './pasted-text'
import type { FileMention } from './file-mentions'
import type { SkillMention } from './skill-mentions'
import type { SessionFileChangesSummary, TurnFileChangesResult } from './file-change-api'
export type * from './file-change-api'
export type * from './session-file-changes'

export type { Locale, LocaleSetting } from './i18n'

export type { PastedTextAttachment, PastedTextAttachmentInput, PastedTextDisplaySegment, FileMention, SkillMention }

/** An app-written stand-in title for an attachments/images-only first message; the renderer translates it. */
export type SessionPreviewFallback = 'pastedText' | 'image'

export interface SessionMeta {
  /** Absolute session file path. */
  path: string
  id: string
  cwd: string
  /** Absolute path of the session file this one was forked, cloned, or branched from. */
  parentSession?: string
  name?: string
  created: string
  modified: string
  /** Size of the session file on disk, as scanned. */
  size: number
  firstMessage: string
  /**
   * The title leans on an image-only user message: no earlier message had text, so `firstMessage`
   * stays empty and the row shows a placeholder. A later message with text takes the title instead.
   */
  firstMessageIsImage?: boolean
  /**
   * The title is an app-written stand-in for an attachments/images-only first message ('pastedText'
   * or 'image'), so the renderer translates it on a locale switch instead of freezing the old word.
   */
  previewFallback?: SessionPreviewFallback
}

export interface WorktreeOwner {
  kind: 'bot'
  taskId: string
}

export interface WorktreeGroup {
  cwd: string
  branch: string
  head?: string
  isPrimary: boolean
  locked: boolean
  missing: boolean
  managed: boolean
  owner?: WorktreeOwner
  naming?: 'pending' | 'naming' | 'failed'
  namingError?: string
  sessions: SessionMeta[]
  /** False only for a worktree found by topology discovery whose session directory has not been read. */
  sessionsLoaded?: boolean
}

export type WorktreeTopology = Omit<WorktreeGroup, 'sessions' | 'sessionsLoaded'>

export interface ProjectWorktreeDiscovery {
  cwd: string
  missing?: boolean
  hasGit: boolean | null
  worktrees: WorktreeTopology[] | null
  gitError?: string
}

export interface WorktreeCreateInfo {
  hasGit: boolean
  hasHead: boolean
}

/** Durable background cleanup; failed jobs remain available for a manual retry. */
export interface WorktreeDeletionJob {
  projectCwd: string
  cwd: string
  branch: string
  attempts: number
  status: 'pending' | 'running' | 'retrying' | 'failed'
  error?: string
  retryAt?: number
}

export interface WorktreeDeletionInfo {
  snapshot?: string
  cwd: string
  branch: string
  dirty: boolean
  unmerged: boolean
  missing: boolean
}

export interface ProjectGroup {
  cwd: string
  name: string
  /** User-defined Pig display alias; omitted when showing the folder's own basename. */
  customName?: string
  /** True when the project root directory does not exist on disk. */
  missing?: boolean
  sessions: SessionMeta[]
  worktrees?: WorktreeGroup[]
  hasGit?: boolean
  gitError?: string
}

export interface RelocateProjectResult {
  oldCwd: string
  project: ProjectGroup
  migratedSessionIds: string[]
}

export interface MoveProjectInput {
  oldCwd: string
  parentDir?: string
  folderName: string
}

export interface MoveProjectDialogTarget {
  cwd: string
  name: string
  suggestedFolderName?: string
  suggestedParentDir?: string
}

/** Which view the workspace shell shows: projects or the Kanban board. */
export type SidebarTab = 'projects' | 'kanban'

export interface SidebarPrefs {
  sidebarTab: SidebarTab
  split: number
  /** Whether the worktree's files and changes column is open. */
  reviewOpen: boolean
}

export interface OpenProjectWorkspace {
  cwd: string
  sessionIds: string[]
  activeSessionId: string | null
  /** Whether this workspace keeps its 全部变更 tab open. */
  changesOpen: boolean
  /** The tab the workbench shows for this workspace: a session id or the changes tab id. */
  activeTabId: string | null
  /**
   * The strip's own order: every session of this worktree plus its changes tab and its browser and
   * terminal tabs, file tabs excluded.
   * `sessionIds` stays the membership — this only arranges it, so a reorder cannot open or close
   * anything. A permutation of the members, which main re-derives on every read and write.
   */
  tabOrder: string[]
}

/**
 * A browser or terminal tab that comes back after a restart. Neither holds a Pi session: a browser
 * returns to its last committed page, a terminal starts a new shell in its scope's directory.
 */
export interface OpenToolTab {
  id: string
  kind: 'browser' | 'terminal' | 'file' | 'external-agent'
  /** The worktree whose strip it sits in, or '' for standalone (no-project) browser/terminal tabs. */
  cwd: string
  /** Browser only, written by main as pages commit; absent until the first navigation. */
  url?: string
  /** Browser only: the session its annotations go to. */
  targetSessionId?: string | null
  /** File only: worktree-relative `/`-separated path for a pinned (non-preview) file tab. */
  path?: string
  /** External agent only: provider id, underlying session id, cached title, and last active view mode. */
  provider?: ExternalAgentProviderId
  externalSessionId?: string
  title?: string
  mode?: ExternalAgentViewMode
  skipPermissions?: boolean
}

/** What the renderer states about a tool or pinned file tab: main alone records browser URLs. */
export type OpenToolTabMembership = Omit<OpenToolTab, 'url'>

export interface OpenProjectSessionsState {
  currentCwd: string | null
  workspaces: OpenProjectWorkspace[]
  /** Open standalone (no-project) browser and terminal tab IDs, in strip order. */
  standaloneOrder: string[]
  /** Active standalone tool tab ID, or null when showing empty home. */
  activeStandaloneTabId: string | null
  /** Every open browser, terminal, and pinned (non-preview) file tab across scopes. */
  tools: OpenToolTab[]
  /** Every split group at the last write, each a merged tab; absent when there were none. */
  splits?: SavedSplitLayout[]
}

export interface SessionRef {
  sessionId: string
  cwd: string
  /** This call gave the session its file: the directory it belongs to should be rescanned. */
  created?: boolean
}

export type CompactionReason = 'manual' | 'memory' | 'threshold' | 'overflow'

export interface LiveCompaction {
  id: string
  reason: CompactionReason
  startedAt: number
  /** Boundary in the renderer's liveMessages array, captured when compaction starts. */
  afterMessageCount: number
  /** Work time the turn had reached when the summary began: where the next block picks up. */
  workMsBefore: number
  endedAt: number | null
  status: 'running' | 'done' | 'failed'
  /** Present once the summary landed, so the landmark can be read without waiting for history. */
  summary?: string
  tokensBefore?: number
  errorMessage?: string
}

/**
 * A failure the session is recovering from. It is never part of the transcript: the retried request
 * either replaces it with an answer, or leaves the last failed attempt as the turn's own outcome.
 */
export type RetryNotice =
  | {
      kind: 'request'
      attempt: number
      maxAttempts: number
      errorMessage: string
      /** Backoff deadline. Past it the retried request is already in flight and only the count is left. */
      endsAt: number
    }
  | {
      kind: 'summary'
      /**
       * Compaction and branch summaries share one retry budget and one payload shape. Only the
       * attempt-start event says which of them is being retried.
       */
      source: 'summary' | 'compaction' | 'branchSummary'
      attempt: number
      maxAttempts: number
      errorMessage: string
      endsAt: number
    }

/** Snapshot of an active run in main, attached when a tab opens a session already streaming. */
export interface SessionLiveState {
  isStreaming: true
  streamStartedAt: number
  messages: unknown[]
  toolUpdates: Record<string, unknown>
  liveCompactions: LiveCompaction[]
  retryNotice: RetryNotice | null
  thinkingDurations: Record<string, number>
}

export interface OpenSessionRef extends SessionRef {
  display: DisplayTurnsResult
  /** Last main-process event included in the open snapshot. */
  eventCursor?: number
  /** Present when main is already running an active turn for this session. */
  live?: SessionLiveState
}

export const THINKING_LEVELS = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const

export type ThinkingLevel = (typeof THINKING_LEVELS)[number]

export function isThinkingLevel(value: unknown): value is ThinkingLevel {
  return typeof value === 'string' && (THINKING_LEVELS as readonly string[]).includes(value)
}

export interface SessionModelInfo {
  id: string
  name: string
  provider: string
  providerName: string
  contextWindow: number
  reasoning: boolean
  /** Supported thinking levels, including off/minimal for plugin settings; empty when it cannot think. */
  thinkingLevels: ThinkingLevel[]
}

export interface SessionContextUsage {
  tokens: number | null
  contextWindow: number
  /** Context tokens past which Pi compacts automatically; null when auto-compaction is off. */
  autoCompactAt: number | null
  percent: number | null
}

export interface SessionTokenStats {
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
  total: number
}

// Sampling heuristics shared by collection and display; burst delivery cannot measure decoding speed.
export const MIN_GENERATION_DURATION_MS = 100
export const MAX_REALISTIC_TPS = 10_000

/** Estimated streamed output; rejected calls contribute only to sampling coverage. */
export interface GenerationStats {
  outputTokens: number
  durationMs: number
  measuredCalls: number
  /** Ended model calls, including replies without reliable stream timing. */
  totalCalls: number
  /**
   * `provider/model` identities behind accepted samples, in first-seen order. A measured model call
   * contributes one entry; a turn that samples several models contributes several, and then the
   * summed figure is a blend rather than any one model's decode speed.
   */
  models: string[]
}

/**
 * The catalog every picker reads. It belongs to the app rather than to a session: one main-side
 * runtime answers for all of them, and a refresh re-reads it once instead of once per open session.
 */
export interface ScopedModelSettings {
  /** Keep original Pi rules, including globs, thinking suffixes and unavailable models. */
  selections: { pattern: string; models: SessionModelInfo[] }[]
  missingProviderPatterns: string[]
  patterns: string[]
  models: SessionModelInfo[]
  warnings: string[]
}

export interface ModelCatalog {
  models: SessionModelInfo[]
  /** Bumped by main on every refresh that changed the list, so a late read cannot win over a newer push. */
  revision: number
  /** Whether a refresh is in flight: an empty list means "not yet" until this is false. */
  refreshing: boolean
}

export interface SessionControls {
  model: SessionModelInfo | null
  thinkingLevel: ThinkingLevel
  /** Saved per-model preference, independent of this session's current (possibly temporary) level. */
  modelThinkingLevel?: ThinkingLevel | null
  thinkingLevels: ThinkingLevel[]
  contextUsage: SessionContextUsage | null
  followUpMessages: string[]
  steeringMessages: string[]
}

export type FollowUpAction = 'steer' | 'edit' | 'dismiss'

export type SlashCommandSource = 'extension' | 'prompt' | 'skill'
export interface SlashCommand {
  name: string
  description?: string
  source: SlashCommandSource
}

/** `git status --porcelain=v1 -z`: one entry per dirty side of a path. */
export type DiffFileStatus = 'added' | 'modified' | 'deleted' | 'renamed' | 'untracked' | 'conflicted'

/**
 * Which slice of the worktree a changes view reads: everything HEAD does not have, only what the index
 * holds, or only what the worktree adds on top of the index. The three are different diffs, not three
 * filters of one: a half-staged file reads differently in each.
 */
export type DiffScope = 'all' | 'staged' | 'unstaged'

/** One row of the review panel: `staged` and `unstaged` keep their own lists, `all` is per path. */
export interface WorktreeDiff {
  git: boolean
  gitMissing?: boolean
  staged: DiffFileEntry[]
  unstaged: DiffFileEntry[]
  all: DiffFileEntry[]
}

export interface DiffWatchError {
  cwd: string
  leaseId: string
  message: string
}

/**
 * One untracked file, read on demand: Git does not produce a patch for it, so the
 * changes tab reads the contents only when its card is opened. Background line counting is separate,
 * bounded, and returns no contents; opening a card also refreshes its cached count.
 */
export type UntrackedFileResult =
  | { kind: 'text'; contents: string; lines: number }
  | { kind: 'binary' }
  | { kind: 'too-large'; bytes: number }
  /** A link stood where a regular file had just been: the read refused it, the row stays visible. */
  | { kind: 'blocked' }
  /** The read failed — a permission, a descriptor table that ran out: the card shows what main said. */
  | { kind: 'failed'; message: string }
  | { kind: 'missing' }

/**
 * One scope of the worktree in one payload: the patch for its tracked files. Untracked ones are not in
 * any diff git prints and are read per card instead — see `UntrackedFileResult`.
 */
export interface WorktreePatch {
  git: boolean
  patch: string
  /** The patch hit its size cap and stops at a file boundary. */
  truncated: boolean
}

export interface DiffFileEntry {
  /** Repo-relative, exactly as git spells it. */
  path: string
  /** Where a rename or copy came from. */
  origPath?: string
  status: DiffFileStatus
  /** Null while counting, or for binary, oversized, or unreadable files. */
  additions: number | null
  deletions: number | null
}

/**
 * One row of the file tree. Paths are worktree-relative and `/`-separated, the same spelling the
 * changes panel uses, so a file the tree opens and a file the review column names are the same string.
 */
export interface FileTreeEntry {
  name: string
  path: string
  kind: 'file' | 'directory' | 'link'
  /** Git ignores it — `.gitignore`, `.git/info/exclude` or the user's global excludes. */
  ignored: boolean
}

/** One level of the tree, read when it is first opened and again whenever the worktree changes. */
export interface DirectoryListing {
  /** The directory this listing is for; `''` is the worktree root. */
  path: string
  entries: FileTreeEntry[]
}

/**
 * One `@` completion row. Paths are worktree-relative and `/`-separated, and a directory carries
 * its trailing slash so the composer can keep completing inside it without another lookup shape.
 */
export interface FileSuggestion {
  path: string
  isDirectory: boolean
}

export interface FileSearchResult {
  entries: FileTreeEntry[]
  truncated: boolean
}

/** What a file chip's hover card shows; `lineCount` is null for binary or oversized files. */
export type FileMentionInfo =
  | { kind: 'missing' }
  | { kind: 'directory'; absolutePath: string; modifiedAt: number }
  | { kind: 'file'; absolutePath: string; modifiedAt: number; lineCount: number | null }

/** A file's identity on disk, so a write can tell whether it still holds the bytes that were read. */
export interface FileStamp {
  mtimeMs: number
  size: number
}

/**
 * One file for a file tab. A link is never followed, so a symlink inside the worktree cannot be a way
 * to read — or write — anything outside it; the bytes are capped and probed for NUL, like an untracked
 * file read for the changes card.
 */
export type FileReadResult =
  | ({ kind: 'text'; contents: string } & FileStamp)
  | ({ kind: 'image'; mimeType: string } & FileStamp)
  | { kind: 'binary'; size: number }
  | { kind: 'too-large'; size: number }
  | { kind: 'link' }
  | { kind: 'missing' }

export type FileWriteResult =
  | ({ kind: 'written' } & FileStamp)
  /** The file no longer holds what the draft was written against: the reader decides what to do. */
  | { kind: 'conflict' }

/** What a rename leaves behind: the worktree-relative path the row now answers to. */
export type FileRenameResult = { path: string }

/** An image block a turn refers to; the bytes stay in main behind a pig-image URL. */
export interface DisplayImage {
  mimeType: string
  url: string
}

export interface DisplayUser {
  text: string
  images: DisplayImage[]
  textAttachments: PastedTextAttachment[]
  textSegments?: PastedTextDisplaySegment[]
}

export type DisplayAnswer =
  | { type: 'text'; text: string }
  | ({ type: 'image' } & DisplayImage)

/**
 * A compaction is a session landmark rather than work: the model's visible context was summarized,
 * so everything before it stops counting towards the window. `afterAnswer` is decided by position in
 * the turn — a summary written behind the last assistant message reads below the answer, an overflow
 * that was compacted and retried keeps its marker inside the work.
 */
export interface DisplayCompaction {
  text: string
  tokensBefore: number
  afterAnswer: boolean
  /**
   * Work done in the turn before this compaction, with earlier compactions of the same turn already
   * subtracted: summarizing is not work, so each block of work ends where the next compaction began.
   */
  workMsBefore: number
  /** How long the summary took, estimated from the entries written either side of it. */
  durationMs: number
}

export interface DisplayBranchSummary {
  text: string
  afterAnswer: boolean
  /** Number of compaction records preceding this handoff in the turn's source stream. */
  compactionsBefore: number
}

export interface DisplayTurn {
  id: string
  user?: DisplayUser
  bash?: { command: string; exitCode?: number; cancelled: boolean }
  /** Original user-message timestamp used to preserve the live Turn DOM key. */
  userTimestamp?: number
  answer: DisplayAnswer[]
  /**
   * The turn's compaction landmarks, in the order Pi appended them. They travel with the projection
   * rather than with the on-demand process disclosure: a landmark that only appears once the work
   * block is expanded is one the reader has to find first.
   */
  compactions: DisplayCompaction[]
  /** Review branch handoffs stay visible without loading the turn's process bodies. */
  branchSummaries: DisplayBranchSummary[]
  /** Persisted Generative UI cards and interactive prompt summaries projected from tool results. */
  uiCards?: WidgetTurnCard[]
  /**
   * Work presence in each interval separated by an inline compaction, including the final interval.
   * Empty intervals stay false; trailing compactions and the standalone command card are excluded.
   * This layout travels with the summary so its headers do not depend on loading process bodies.
   */
  workBlocks: boolean[]
  /** Per-interval tool call counts matching `workBlocks`, so settled summaries render before lazy loading. */
  workBlockCounts?: Array<Record<string, number>>
  errorMessage?: string
  startedAt: number
  endedAt: number
  /** Whether the turn has work beyond its summaries: the process disclosure has something behind it. */
  hasProcess: boolean
  /** The persisted assistant outcome; trailing compactions or summaries do not change its identity. */
  replyEntryId?: string
  /** The turn's last visible entry: forking at it keeps the whole turn. */
  lastEntryId: string
  /** Summed over every model call of the turn; absent when no call reported usage. */
  usage?: TurnUsage
}

export interface TurnUsage extends SessionTokenStats {
  calls: number
}

/**
 * One minimap row for a turn the renderer has not loaded: a weight and nothing else.
 * `bytes` is the turn's user line clamped, so a screenshot turn does not flatten the scale.
 */
export interface TurnSummary {
  id: string
  bytes: number
  hasImages: boolean
}

export interface DisplayTurnsResult {
  leafId: string | null
  turns: DisplayTurn[]
  /** Where `turns[0]` sits in the branch's full turn list. */
  startIndex: number
  /** Turns in the whole branch: the window can grow until `startIndex` reaches zero. */
  totalTurns: number
  /** Weights for every turn of the branch, oldest first. Omitted by window paging. */
  summary?: TurnSummary[]
  /**
   * Set when turns remain above the window but their count is still unknown: opening shows the tail
   * before the branch index exists, and `session:window` corrects `startIndex` and `totalTurns`.
   */
  indexPending?: boolean
}

/** Pushed once a pending session's branch index exists, replacing provisional window counts. */
export interface SessionWindowUpdate {
  sessionId: string
  leafId: string | null
  startIndex: number
  totalTurns: number
  summary?: TurnSummary[]
}

/** Pushed instead of a window when the background index cannot be built for this session. */
export interface SessionWindowFailure {
  sessionId: string
  error: string
}

export type SessionWindowMessage = SessionWindowUpdate | SessionWindowFailure

/**
 * Pushed after a listing when a session's name only shows up past the prefix the listing reads, because
 * it was appended to the end of a long file. The row already rendered with its first message as title.
 */
export interface SessionNameUpdate {
  sessionId: string
  path: string
  name: string
}

export interface SessionBranchOptions {
  /** Tree restoration stops before a user message and returns it as unsent input. */
  restoreUserInput?: boolean
  /** Preserve the branch being left using Pi's branch-summary flow. */
  summarize?: boolean
  customInstructions?: string
}

export interface RestoredSessionPrompt {
  text: string
  images: Array<{ mimeType: string; data: string }>
  textAttachments?: PastedTextAttachmentInput[]
  fileMentions?: FileMention[]
  skillMentions?: SkillMention[]
}

/** A Pi fork is a separate session whose composer restores the selected user message. */
export interface ForkedSessionRef extends OpenSessionRef {
  /** Present for a fork before a user message, which hands that message back as input. */
  restoredPrompt?: RestoredSessionPrompt
}

/** `before` drops the entry and restores its prompt; `at` keeps everything through the entry. */
export type ForkPosition = 'before' | 'at'

/** Switching a branch answers with the new window and any input restored from the selected node. */
export interface SessionBranchRef extends DisplayTurnsResult {
  cancelled?: boolean
  restoredPrompt?: RestoredSessionPrompt
}

export interface SessionTreeGutter {
  position: number
  show: boolean
}

/** Mirrors pi's `/tree` Ctrl+O filter cycle: default, no-tools, user-only, labeled-only, all. */
export type SessionTreeView = 'default' | 'no-tools' | 'user-only' | 'labeled-only' | 'all'

export interface SessionTreeRow {
  id: string
  parentId: string | null
  indent: number
  gutters: SessionTreeGutter[]
  showConnector: boolean
  isLast: boolean
  isVirtualRootChild: boolean
  foldable: boolean
  onPath: boolean
  current: boolean
  kind: 'user' | 'assistant' | 'tool' | 'other'
  text: string
  /** The entry's resolved label, if pi or pig marked it: shown as a chip, and what labeled-only keeps. */
  label?: string
}

export type SendShortcut = 'enter' | 'shift-enter'
export type Appearance = 'system' | 'light' | 'dark'
export type SurfaceStyle = 'glass' | 'solid'

export type ProviderAuthType = 'oauth' | 'api_key'

export interface SettingsProvider {
  id: string
  name: string
  oauth: { name: string; loginLabel?: string; subscription: boolean } | null
  apiKey: { name: string; canLogin: boolean } | null
  configured: boolean
  using: ProviderAuthType | null
  source?: string
}

/** A cancelled login is a normal outcome, not a rejection: nothing was written and nothing failed. */
export type SettingsLoginResult = { cancelled: true } | { cancelled: false; providers: SettingsProvider[] }

export type SettingsAuthPrompt =
  | { type: 'text' | 'secret' | 'manual_code'; message: string; placeholder?: string }
  | {
      type: 'select'
      message: string
      options: { id: string; label: string; description?: string }[]
    }

export type SettingsAuthNotify =
  | { type: 'info'; message: string; links?: { url: string; label?: string }[] }
  | { type: 'auth_url'; url: string; instructions?: string }
  | { type: 'device_code'; userCode: string; verificationUri: string; expiresInSeconds?: number }
  | { type: 'progress'; message: string }

export type SettingsAuthEvent =
  | { kind: 'prompt'; id: string; prompt: SettingsAuthPrompt }
  | { kind: 'notify'; event: SettingsAuthNotify }

export type PromptStreamingBehavior = 'steer' | 'followUp'

export interface DefaultSessionSettings {
  model: SessionModelInfo | null
  thinkingLevel: ThinkingLevel | null
  thinkingLevels: ThinkingLevel[]
}

export interface ThemePrefs {
  surfaceStyle: SurfaceStyle
  appearance: Appearance
  lightTheme: PaletteId
  darkTheme: PaletteId
}

export interface OnboardingState {
  /** Whether the first-run full-screen setup wizard was finished or skipped. */
  completed: boolean
  /** Whether the in-app quick-start checklist was manually dismissed. */
  checklistDismissed: boolean
  triedBot?: boolean
  triedStarterPrompt?: boolean
  exploredExtras?: boolean
}

export type OnboardingPatch = Partial<OnboardingState>

export interface AppSettings extends ThemePrefs {
  sendShortcut: SendShortcut
  /** Only the user's changes; see `resolveShortcuts`. */
  shortcuts: ShortcutOverrides
  completionNotifications: boolean
  approvalNotifications: boolean
  /** The stored choice: a locale, or `system` to follow the OS language. */
  localeSetting: LocaleSetting
  /** The OS language resolved against the shipped locales, for the `system` option's label. */
  systemLocale: Locale
  defaultModel: SessionModelInfo | null
  defaultThinkingLevel: ThinkingLevel | null
  thinkingLevels: ThinkingLevel[]
  /** Pi's shared settings could not be read; Pig's own preferences still load. Null once they read or save again. */
  defaultSettingsError?: string | null
  /** User-imported custom themes from `$PIG_DIR/themes.json`. */
  customThemes: CustomThemeRecord[]
  /** Set when `$PIG_DIR/themes.json` is malformed or unreadable; cleared on next clean read or save. */
  customThemesError?: string | null
  providers: SettingsProvider[]
  /** First-run wizard and progressive quick-start checklist state. */
  onboarding?: OnboardingState
}

export type ReviewStep = 'preset' | 'branch' | 'commit' | 'instructions' | 'folders' | 'pr' | 'start' | 'finish'

export interface ReviewOption {
  value: string
  label: string
  description?: string
  recommended?: boolean
}

export type ReviewReturnPhase = 'returning' | 'summarizing'

export interface ReviewFeedback {
  level: 'warning' | 'error'
  message: string
  detail?: string
}

export type SystemUIEvent =
  | { kind: 'review-prompt'; id: string; sessionId: string; method: 'choose' | 'edit'; step: ReviewStep; options?: ReviewOption[]; prefill?: string; error?: string }
  | { kind: 'dismiss'; id: string; sessionId: string }
  | { kind: 'notify'; sessionId: string; plugin: 'review' | 'memory' | 'host'; message: string; level: 'info' | 'warning' | 'error' }
  | { kind: 'review-state'; sessionId: string; active: boolean }
  | { kind: 'review-returning'; sessionId: string; returning: boolean; phase?: ReviewReturnPhase }
  | { kind: 'review-feedback'; sessionId: string; feedback: ReviewFeedback | null }
  | { kind: 'reset'; sessionId: string }

export interface FileMemorySettings {
  fileMemory?: import('./long-term-memory').LongTermSettings
}
export type FileMemorySettingsPatch = { fileMemory?: FileMemorySettings['fileMemory'] | null }

export interface MemorySettings {
  fileMemory?: import('./long-term-memory').LongTermSettings
  observeAfterTokens?: number
  reflectAfterTokens?: number
  observerChunkMaxTokens?: number
  compactAfterTokens?: number
  compactAfterTokensMode?: 'calibrated' | 'ratio'
  compactAfterTokensRatio?: number
  compactionMaxRetainedTokens?: number
  compactionSummaryMaxTokens?: number
  compactionCatchUpMaxChunks?: number
  workerMemoryMaxTokens?: number
  observationsPoolMaxTokens?: number
  observationsPoolTargetTokens?: number
  agentMaxTurns?: number
  agentMaxTokens?: number
  model?: { provider: string; id: string; thinking?: ThinkingLevel }
  fallbackModel?: { provider: string; id: string; thinking?: ThinkingLevel }
  showWorkerNotifications?: boolean
  showCompactionNotifications?: boolean
  consolidateWhenIdle?: boolean
  enableInProjects?: boolean
  passive?: boolean
  debugLog?: boolean
}

export type MemorySettingsPatch = { [K in keyof MemorySettings]?: MemorySettings[K] | null }

export type SessionMemoryRelevance = 'low' | 'medium' | 'high' | 'critical'
export type SessionMemoryCompactionKind = 'context' | 'observed' | 'estimated'
export type SessionMemoryConsolidationPhase = 'observer' | 'reflector' | 'dropper'
/**
 * `visible`: active in the latest compaction summary and full ledger.
 * `pending`: recorded after the last compaction; takes effect on the next compaction.
 * `pendingDrop`: still in the latest compaction summary; scheduled for removal on the next full fold.
 */
export type SessionMemoryObservationState = 'visible' | 'pending' | 'pendingDrop'

export interface SessionMemoryObservation {
  id: string
  content: string
  timestamp: string
  relevance: SessionMemoryRelevance
  tokenCount: number
  sourceCount: number
  state: SessionMemoryObservationState
}

export interface SessionMemoryReflection {
  id: string
  content: string
  tokenCount: number
  supportingCount: number
  visible: boolean
}

export interface SessionMemoryTrigger {
  current: number
  target: number
}

export interface SessionMemoryDetail {
  passive: boolean
  counts: {
    observationsRecorded: number
    observationsDropped: number
    observationsActive: number
    observationsVisible: number
    observationsPendingAdd: number
    observationsPendingDrop: number
    reflectionsRecorded: number
    reflectionsVisible: number
    reflectionsPendingAdd: number
  }
  triggers: {
    observation: SessionMemoryTrigger
    reflection: SessionMemoryTrigger
    compaction: SessionMemoryTrigger & { kind: SessionMemoryCompactionKind }
  }
  pools: {
    observerBacklogTokens: number
    visibleObservationTokens: number
    visibleObservationMaxTokens: number
    activeObservationTokens: number
    activeObservationTargetTokens: number
    reflectionTokens: number
  }
  inFlight: {
    consolidation: boolean
    consolidationPhase?: SessionMemoryConsolidationPhase
    autoCompaction: boolean
    compactionHook: boolean
  }
  errors: {
    observer?: string
    reflector?: string
    dropper?: string
  }
  observations: SessionMemoryObservation[]
  reflections: SessionMemoryReflection[]
}

export type SubagentStatus =
  | 'queued' | 'running' | 'completed' | 'failed' | 'timeout' | 'turn_limit' | 'aborted' | 'interrupted'

export const SUBAGENT_RESULT_TYPE = 'subagent-result'

/** What the timeline shows of a turn: the same summary as a process group header. */
export interface SubagentTurn {
  tools: string[]
  thinking: boolean
}

/** One spawned subagent as its parent session sees it; persisted in the parent's subagent index. */
export interface SubagentInfo {
  id: string
  /** The user-message entry starting the parent's run; absent in older indexes. */
  parentTurnId?: string
  appearance?: SubagentAppearance
  parentSessionId: string
  /** Used by startup cleanup; absent in indexes created before orphan cleanup existed. */
  parentSessionFile?: string
  toolCallId: string
  title: string
  prompt: string
  background: boolean
  status: SubagentStatus
  model?: { provider: string; id: string; thinkingLevel?: ThinkingLevel }
  /** Why the configured model was not used; absent when no fallback happened. */
  fallbackReason?: string
  createdAt: number
  startedAt?: number
  endedAt?: number
  turns: number
  /** 0 means unlimited. */
  maxTurns: number
  /** Tool calls of each started turn, for the timeline. */
  turnTools: SubagentTurn[]
  toolCounts: Record<string, number>
  /** Paths changed through edit/write only; bash changes are not attributed. */
  editedFiles: string[]
  activity?: string
  /** Summed over the child's model calls like a turn's usage; absent before the first call reports one. */
  usage?: TurnUsage
  cost: number
  output?: string
  error?: string
  sessionFile?: string
  cleared?: boolean
}

export interface SubagentListUpdate {
  parentSessionId: string
  subagents: SubagentInfo[]
}

/** Details of a subagent-result custom message. */
export interface SubagentResultDetails {
  subagents: { id: string; title: string; status: SubagentStatus }[]
}

export interface SubagentSettings {
  model?: { provider: string; id: string }
  thinkingLevel?: ThinkingLevel
  maxConcurrent: number
  timeoutMinutes: number
  maxTurns: number
}

export type SubagentSettingsPatch = {
  model?: { provider: string; id: string } | null
  thinkingLevel?: ThinkingLevel | null
  maxConcurrent?: number
  timeoutMinutes?: number
  maxTurns?: number
}

/** Search providers supported by Pig's small web plugin. */
export interface WebSearchProviderOption {
  id: string
  name: string
  kind: 'key' | 'none'
  apiKeyKey?: string
  apiKeyEnv?: string
}

export interface WebSearchProviderState extends WebSearchProviderOption {
  apiKey: string
  envAvailable: boolean
  apiKeySource: 'env' | 'config'
  source: 'config' | 'env' | null
}

export interface WebSearchSettings {
  provider: string | null
  addedProviders: string[]
  maxInlineContentChars: number | null
}

export interface WebSearchSettingsState {
  settings: WebSearchSettings
  providers: WebSearchProviderState[]
  /** Unreadable or malformed files cannot be overwritten. */
  error: string | null
}

/** Null removes a setting; omitted fields and unsupported legacy keys remain untouched. */
export interface WebSearchSettingsPatch {
  provider?: string | null
  addedProviders?: string[]
  maxInlineContentChars?: number | null
  providers?: Record<string, { apiKey?: string | null; apiKeySource?: 'env' | 'config' }>
}

export interface WebSearchTestResult {
  ok: boolean
  message: string
}

export interface BashExecutionResult {
  output: string
  exitCode?: number
  cancelled: boolean
  truncated: boolean
}

export interface ProjectDirectoryListing {
  path: string
  home: string
  parent: string | null
  breadcrumbs: { name: string; path: string }[]
  /** Set when a plugin file path was browsed: `path` is its folder and this file is preselected. */
  file?: string
  directories: { name: string; path: string; git: boolean | null; warning?: string; kind?: 'directory' | 'file' }[]
  truncated: boolean
}

/** Folders whose names match below one directory; `truncated` means the search stopped at a limit. */
export interface ProjectDirectorySearch {
  path: string
  query: string
  directories: { name: string; path: string; relativePath: string; git: boolean | null; warning?: string }[]
  truncated: boolean
}

export type * from './browser'
export type * from './terminal'
export type * from './processes'

export interface DefaultProjectsLocation {
  defaultParentDir: string
  parentExists: boolean
  homeDir: string
}

export interface SaveFileAsResult {
  saved: boolean
  path?: string
}

export interface SavePreviewImageAsPayload {
  url?: string
  bytes?: Uint8Array
  suggestedName?: string
}

export interface WindowState {
  maximized: boolean
}

export interface WindowControlsApi {
  minimize: () => Promise<void>
  toggleMaximize: () => Promise<WindowState>
  close: () => Promise<void>
  getState: () => Promise<WindowState>
  onStateChanged: (listener: (state: WindowState) => void) => () => void
}

export interface SessionApi extends ToolSettingsApi, SkillsApi, SessionCapabilitiesApi, SettingsEventsApi, QuitApi, CustomModelsApi {
  windowControls: WindowControlsApi
  bookmarks: BookmarksApi
  kanban: KanbanApi
  spaces: ProjectSpacesApi
  sessionAgent: SessionAgentUiApi
  bot: BotApi
  browser: import('./browser').BrowserApi
  persona: import('./persona').PersonaApi
  dream: import('./dream').DreamApi
  longTermMemory: import('./long-term-memory').LongTermMemoryApi
  conversationFeatures: import('./features').ConversationFeaturesApi
  permissions: import('./permissions').PermissionsApi
  processes: import('./processes').ProcessApi
  terminal: import('./terminal').TerminalApi
  externalAgents: ExternalAgentsApi
  remote: RemoteApi
  updater: UpdaterApi
  voice: VoiceApi
  listProjects: () => Promise<ProjectGroup[]>
  discoverOpenedWorktrees: () => Promise<ProjectWorktreeDiscovery[]>
  listWorktreeSessions: (projectCwd: string, cwd: string) => Promise<SessionMeta[]>
  listProject: (cwd: string) => Promise<ProjectGroup | null>
  browseProjectDirectories: (path?: string, showHidden?: boolean, includeFiles?: boolean) => Promise<ProjectDirectoryListing>
  searchProjectDirectories: (path: string, query: string, showHidden: boolean) => Promise<ProjectDirectorySearch>
  /** Stops this window's in-flight folder search; a new search also supersedes the previous one. */
  cancelProjectDirectorySearch: () => Promise<void>
  openProject: (path: string) => Promise<ProjectGroup>
  renameProject: (cwd: string, name: string) => Promise<ProjectGroup>
  relocateProject: (oldCwd: string, newPath: string) => Promise<RelocateProjectResult>
  moveProject: (input: MoveProjectInput) => Promise<RelocateProjectResult>
  onRequestMoveProject: (listener: (target: MoveProjectDialogTarget) => void) => () => void
  unpinProject: (cwd: string) => Promise<void>
  reorderProjects: (cwds: string[]) => Promise<string[]>
  prepareSession: (sessionId: string) => Promise<SessionRef>
  createSession: (cwd: string, sessionId?: string) => Promise<SessionRef>
  promoteSession: (sessionId: string) => Promise<void>
  discardDraftSession: (sessionId: string) => Promise<void>
  getDefaultProjectsLocation: () => Promise<DefaultProjectsLocation>
  openSession: (path: string) => Promise<OpenSessionRef>
  closeSession: (sessionId: string) => Promise<void>
  createWorktree: (projectCwd: string, options?: { initGit?: boolean }) => Promise<{ cwd: string; project: ProjectGroup } | null>
  worktreeCreateInfo: (projectCwd: string) => Promise<WorktreeCreateInfo>
  worktreeDeletionInfo: (projectCwd: string, cwd: string) => Promise<WorktreeDeletionInfo>
  /** Returns after validation, session shutdown and durable enqueue, not directory cleanup. */
  deleteWorktree: (projectCwd: string, cwd: string, confirmation?: string) => Promise<{ cwd: string } | null>
  listWorktreeDeletions: () => Promise<WorktreeDeletionJob[]>
  retryWorktreeDeletion: (cwd: string) => Promise<void>
  onWorktreeDeletionsChanged: (listener: (jobs: WorktreeDeletionJob[]) => void) => () => void
  /**
   * Names a worktree whose first attempt failed, from the earliest session's first message. Returns
   * as soon as the attempt is recorded; the outcome arrives through `onProjectsChanged` like the first try.
   */
  retryWorktreeNaming: (projectCwd: string, cwd: string) => Promise<void>
  onProjectsChanged: (listener: (projectCwd: string) => void) => () => void
  onSessionNames: (listener: (updates: SessionNameUpdate[]) => void) => () => void
  deleteSession: (sessionId: string, path: string, cwd: string) => Promise<void>
  renameSession: (sessionId: string, name: string, path?: string) => Promise<void>
  prompt: (
    sessionId: string,
    text: string,
    images?: { mimeType: string; data: string }[],
    textAttachments?: PastedTextAttachmentInput[],
    streamingBehavior?: PromptStreamingBehavior,
    fileMentions?: FileMention[],
    skillMentions?: SkillMention[]
  ) => Promise<void>
  abort: (sessionId: string) => Promise<void>
  executeBash: (sessionId: string, command: string, id: string) => Promise<BashExecutionResult>
  abortBash: (sessionId: string) => Promise<void>
  /** Cancels the compaction in progress without touching a running agent or its queued prompts. */
  abortCompaction: (sessionId: string) => Promise<void>
  /** Stops a tree-navigation branch summary; the navigation then resolves as cancelled. */
  abortBranchSummary: (sessionId: string) => Promise<void>
  /**
   * Compacts the session context on demand. Any run in progress is aborted first, and a manual
   * compaction never resumes it. Failures reach the renderer as `compaction_end`, not as rejection.
   */
  compactSession: (sessionId: string, instructions?: string) => Promise<void>
  /** Recorded edit/write operations on the current branch, per file and per turn; not the Git diff. */
  getSessionFileChanges: (sessionId: string) => Promise<SessionFileChangesSummary>
  /** Every file one turn changed, with each recorded operation and its patch. */
  getTurnFileChanges: (sessionId: string, turnId: string) => Promise<TurnFileChangesResult>
  getDisplayTurns: (sessionId: string) => Promise<DisplayTurnsResult>
  getTurnWindow: (sessionId: string, start: number, count: number) => Promise<DisplayTurnsResult>
  getTurnMessages: (sessionId: string, turnId: string) => Promise<unknown[]>
  getSessionTrees: (
    sessionId: string,
    views?: SessionTreeView[]
  ) => Promise<Partial<Record<SessionTreeView, SessionTreeRow[]>>>
  setSessionLabel: (sessionId: string, targetId: string, label: string, path?: string) => Promise<void>
  viewBranch: (sessionId: string, tipId: string, options?: SessionBranchOptions) => Promise<SessionBranchRef>
  forkSession: (sessionId: string, entryId: string, position: ForkPosition) => Promise<ForkedSessionRef | null>
  getControls: (sessionId: string) => Promise<SessionControls>
  getTokenStats: (sessionId: string) => Promise<SessionTokenStats>
  getCommands: (sessionId: string) => Promise<SlashCommand[]>
  exportSession: (sessionId: string) => Promise<{ path: string } | null>
  setModel: (sessionId: string, provider: string, id: string) => Promise<SessionControls>
  setThinking: (sessionId: string, level: ThinkingLevel) => Promise<SessionControls>
  setModelThinkingPreference: (sessionId: string, remember: boolean) => Promise<SessionControls>
  /** The shared catalog, always read latest; a session id only says which probes to skip. */
  getScopedModels: () => Promise<ScopedModelSettings>
  setScopedModels: (patterns: string[]) => Promise<void>
  onScopedModelsChanged: (listener: () => void) => () => void
  getModelCatalog: () => Promise<ModelCatalog>
  /** Re-reads the runtime and pushes the result to every window, including this one. */
  refreshModelCatalog: () => Promise<ModelCatalog>
  followUpAction: (sessionId: string, index: number, action: FollowUpAction, mode?: PromptStreamingBehavior) => Promise<RestoredSessionPrompt | null>
  getSidebarPrefs: () => Promise<SidebarPrefs>
  setSidebarPrefs: (patch: Partial<SidebarPrefs>) => Promise<SidebarPrefs>
  readDirectory: (cwd: string, path: string) => Promise<DirectoryListing>
  searchFiles: (cwd: string, query: string, hideIgnored: boolean) => Promise<FileSearchResult>
  cancelFileSearch: () => Promise<void>
  suggestFiles: (cwd: string, query: string) => Promise<FileSuggestion[]>
  fileMentionInfo: (cwd: string, path: string) => Promise<FileMentionInfo>
  localFileMentionInfo: (path: string) => Promise<FileMentionInfo>
  /** Resolves an HTML5 dropped `File` to its native OS filesystem path via Electron `webUtils`, or `''`. */
  getPathForFile: (file: File) => string
  readFile: (cwd: string, path: string) => Promise<FileReadResult>
  /**
   * Writes a file tab's draft. `expected` is the stamp the draft was edited against: a file that has
   * moved on since then answers `conflict` instead of being overwritten, unless the reader said so.
   */
  writeFile: (
    cwd: string,
    path: string,
    contents: string,
    options: { expected?: FileStamp; overwrite?: boolean }
  ) => Promise<FileWriteResult>
  /** 打开方式…: hands the file to the desktop instead of opening a tab for it. */
  openFileExternally: (cwd: string, path: string) => Promise<void>
  openLocalFileExternally: (path: string) => Promise<void>
  revealFileExternally: (cwd: string, path: string) => Promise<void>
  saveFileAs: (cwd: string, path: string) => Promise<SaveFileAsResult>
  openPreviewImageExternally: (url: string) => Promise<void>
  revealPreviewImageExternally: (url: string) => Promise<void>
  savePreviewImageAs: (payload: SavePreviewImageAsPayload) => Promise<SaveFileAsResult>
  /** The file tree's own writes, asked for from a row's context menu. */
  createFile: (cwd: string, path: string) => Promise<{ path: string }>
  createDirectory: (cwd: string, path: string) => Promise<{ path: string }>
  renameEntry: (cwd: string, path: string, name: string) => Promise<FileRenameResult>
  trashEntry: (cwd: string, path: string) => Promise<void>
  /** Puts the row's absolute path on the clipboard, resolved in main. */
  copyPath: (cwd: string, path: string) => Promise<void>
  readWorktreeDiff: (cwd: string) => Promise<WorktreeDiff>
  countUntrackedFiles: (cwd: string, paths: string[]) => Promise<Record<string, number | null>>
  readWorktreePatch: (cwd: string, scope: DiffScope) => Promise<WorktreePatch>
  readUntrackedFile: (cwd: string, path: string) => Promise<UntrackedFileResult>
  watchWorktreeDiff: (cwd: string) => Promise<string>
  unwatchWorktreeDiff: (cwd: string, leaseId: string) => Promise<void>
  onDiffChanged: (listener: (cwd: string) => void) => () => void
  onDiffWatchError: (listener: (error: DiffWatchError) => void) => () => void
  getOpenProjectSessions: () => Promise<OpenProjectSessionsState>
  /** `activeTabId` is the strip's own selection: a session id, or a worktree's changes tab. */
  selectOpenProjectWorkspace: (
    cwd: string,
    sessionId: string | null,
    activeTabId: string | null
  ) => Promise<void>
  saveOpenProjectChangesTab: (cwd: string, open: boolean, activeTabId: string | null) => Promise<void>
  /** Records a worktree's strip order: its sessions, changes, browser, terminal, and pinned file tabs. */
  saveOpenProjectTabOrder: (cwd: string, tabIds: string[]) => Promise<void>
  /** Records standalone (no-project) tool tabs and which one was active. */
  saveOpenStandaloneTabs: (tabIds: string[], activeTabId: string | null) => Promise<void>
  /** Records open browser, terminal, and pinned (non-preview) file tabs; new ones join their strip tail. */
  saveOpenToolTabs: (tabs: OpenToolTabMembership[]) => Promise<void>
  /** Every split group; an empty list once nothing is split. */
  saveOpenSplitLayouts: (layouts: SavedSplitLayout[]) => Promise<void>
  /** Native material support is available synchronously, before the document's first paint. */
  readonly supportsGlass: boolean
  /** Lifts the startup screen covering the window; later calls and reloads are ignored. */
  notifyStartupReady: () => void
  /** Records the settled workspace's geometry blueprint so the next cold launch aligns 1:1. */
  saveStartupBlueprint: (blueprint: import('./startup-blueprint').StartupBlueprint) => Promise<void>
  getSettings: () => Promise<SettingsReply<AppSettings>>
  isMemoryEnabled: (sessionId: string) => Promise<boolean>
  getMemorySettings: () => Promise<FileMemorySettings>
  setMemorySettings: (patch: FileMemorySettingsPatch) => Promise<FileMemorySettings>
  getMemoryDefaults: () => Promise<Record<string, number>>
  getObservationalMemorySettings: () => Promise<MemorySettings>
  setObservationalMemorySettings: (patch: MemorySettingsPatch) => Promise<MemorySettings>
  getMemoryDetail: (sessionId: string) => Promise<SessionMemoryDetail>
  getReviewSettings: () => Promise<Record<string, string | number | boolean>>
  setReviewSettings: (patch: Record<string, string | number | boolean | null>) => Promise<Record<string, string | number | boolean>>
  getWebSearchSettings: () => Promise<WebSearchSettingsState>
  setWebSearchSettings: (patch: WebSearchSettingsPatch) => Promise<WebSearchSettingsState>
  testWebSearch: (provider: string | null) => Promise<WebSearchTestResult>
  replyReviewUI: (id: string, value: string | null) => Promise<void>
  onSystemUI: (listener: (event: SystemUIEvent) => void) => () => void
  onPluginsChanged: (listener: () => void) => () => void
  listSubagents: (parentSessionId: string) => Promise<SubagentInfo[]>
  abortSubagent: (parentSessionId: string, id: string) => Promise<void>
  abortAllSubagents: (parentSessionId: string) => Promise<void>
  clearFinishedSubagents: (parentSessionId: string) => Promise<void>
  getSubagentTranscript: (parentSessionId: string, id: string) => Promise<unknown[]>
  getSubagentSettings: () => Promise<SubagentSettings>
  setSubagentSettings: (patch: SubagentSettingsPatch) => Promise<SubagentSettings>
  onSubagentsChanged: (listener: (update: SubagentListUpdate) => void) => () => void
  setSendShortcut: (shortcut: SendShortcut) => Promise<SettingsReply<{ sendShortcut: SendShortcut }>>
  setShortcuts: (patch: ShortcutPatch) => Promise<SettingsReply<{ shortcuts: ShortcutOverrides }>>
  setCompletionNotifications: (enabled: boolean) => Promise<SettingsReply<{ completionNotifications: boolean }>>
  setApprovalNotifications: (enabled: boolean) => Promise<SettingsReply<{ approvalNotifications: boolean }>>
  setLocaleSetting: (
    locale: LocaleSetting
  ) => Promise<SettingsReply<{ localeSetting: LocaleSetting; systemLocale: Locale }>>
  setTheme: (patch: Partial<ThemePrefs>) => Promise<SettingsReply<ThemePrefs>>
  setOnboarding: (patch: OnboardingPatch) => Promise<SettingsReply<{ onboarding: OnboardingState }>>
  importCustomTheme: (
    json: string,
    options?: { replace?: boolean }
  ) => Promise<SettingsReply<{ theme: CustomThemeRecord; customThemes: CustomThemeRecord[]; replaced: boolean; lightTheme: PaletteId; darkTheme: PaletteId }>>
  deleteCustomTheme: (
    id: CustomPaletteId
  ) => Promise<SettingsReply<{ customThemes: CustomThemeRecord[]; lightTheme: PaletteId; darkTheme: PaletteId }>>
  pickThemeFile: () => Promise<{ name: string; content: string } | null>
  exportThemeFile: (defaultFileName: string, json: string) => Promise<{ path: string } | null>
  setDefaultModelSetting: (provider: string, id: string) => Promise<SettingsReply<DefaultSessionSettings>>
  setDefaultThinkingSetting: (level: ThinkingLevel) => Promise<SettingsReply<DefaultSessionSettings>>
  listProviders: () => Promise<SettingsProvider[]>
  loginProvider: (providerId: string, authType: ProviderAuthType) => Promise<SettingsLoginResult>
  logoutProvider: (providerId: string) => Promise<SettingsProvider[]>
  replyAuthPrompt: (id: string, value: string | null) => Promise<void>
  cancelLogin: () => Promise<void>
  onEvent: (listener: (event: unknown) => void) => () => void
  setVisibleNotificationSessions: (sessionIds: string[]) => Promise<void>
  onNotificationClick: (listener: (sessionId: string) => void) => () => void
  onSessionWindow: (listener: (update: SessionWindowMessage) => void) => () => void
  /** Pushed when an extension moves the session leaf; null means the root before any entry. */
  onSessionBranchChanged: (listener: (sessionId: string, leafId: string | null) => void) => () => void
  onAuthEvent: (listener: (event: SettingsAuthEvent) => void) => () => void
  onModelCatalog: (listener: (catalog: ModelCatalog) => void) => () => void
}
