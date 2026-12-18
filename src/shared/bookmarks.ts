/** Bookmarks reference persisted replies; the session log or external CLI history remains the source of content. */
import type { SessionMeta } from './api'
import type { ExternalAgentProviderId } from './external-agents'

export interface ExternalAgentBookmarkMeta {
  /** External-agent tab ID (`ext:<provider>:<externalSessionId>`). */
  id: string
  provider: ExternalAgentProviderId
  externalSessionId: string
  cwd: string
  title: string
  firstMessage: string
  skipPermissions?: boolean
}

export interface ProjectReplyBookmark {
  id: string
  session: SessionMeta
  kind: 'project'
  turnId: string
  /** Stable assistant reply entry, not the turn's mutable tail. */
  entryId: string
  preview: string
  createdAt: number
}

export interface ExternalAgentReplyBookmark {
  id: string
  kind: 'external-agent'
  externalAgent: ExternalAgentBookmarkMeta
  /** 0-based absolute turn index within the linear external-agent conversation. */
  turnIndex: number
  turnId: string
  /** Canonical turn-indexed entry ID (`turn-<turnIndex + 1>`). */
  entryId: string
  preview: string
  createdAt: number
}

export type ReplyBookmark = ProjectReplyBookmark | ExternalAgentReplyBookmark

export interface BookmarkSnapshot {
  revision: number
  items: ReplyBookmark[]
}

export interface BookmarksApi {
  list(): Promise<BookmarkSnapshot>
  add(sessionId: string, turnId: string, entryId: string, title: string): Promise<BookmarkSnapshot>
  remove(id: string): Promise<BookmarkSnapshot>
  locate(id: string): Promise<{ turnIndex: number | null }>
  onChanged(listener: () => void): () => void
}

export function replyBookmarkId(sessionId: string, entryId: string): string {
  return `${sessionId}/${entryId}`
}

export function externalAgentReplyEntryId(turnIndex: number): string {
  return `turn-${turnIndex + 1}`
}

export function parseExternalAgentReplyEntryId(entryId: string): number | null {
  const match = /^turn-([1-9]\d*)$/.exec(entryId)
  if (!match) return null
  const num = Number(match[1])
  return Number.isSafeInteger(num) ? num - 1 : null
}

export function bookmarkSessionId(item: ReplyBookmark): string {
  return item.kind === 'external-agent' ? item.externalAgent.id : item.session.id
}

export function bookmarkChatTitle(item: ReplyBookmark): string {
  return item.kind === 'external-agent'
    ? item.externalAgent.title || item.externalAgent.firstMessage
    : item.session.name || item.session.firstMessage
}
