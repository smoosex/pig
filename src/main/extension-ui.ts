/** Dialog promises are owned by a window and session/action; timeout, reload and window teardown cancel them. */
import { randomUUID } from 'node:crypto'
import type { BrowserWindow, WebContents, Event, WebContentsDidStartNavigationEventParams } from 'electron'
import type { ExtensionUIContext } from '@earendil-works/pi-coding-agent'
import type { ExtensionUIEvent } from '../shared/api'
import { MAX_APPROVAL_REASON_LENGTH } from '../shared/tool-settings'
import type { ApprovalOptions } from './permissions/approval'
import { mcpSdk } from './mcp/sdk'
import { approvalDelegation, onApprovalDelegationEnded } from './permissions/delegation'

type Scope = 'extension' | 'process' | 'subagent'
type ApprovalSource = Extract<ExtensionUIEvent, { kind: 'prompt' }>['approvalSource']
export interface PendingApprovalRecord {
  id: string
  owner: string
  controller?: string
  title: string
  message?: string
  options?: string[]
  createdAt: number
}

export type ApprovalLifecycleEvent =
  | { type: 'created'; record: PendingApprovalRecord }
  | { type: 'resolved'; id: string; owner: string }

const approvalListeners = new Set<(event: ApprovalLifecycleEvent) => void>()

export function onApprovalLifecycle(listener: (event: ApprovalLifecycleEvent) => void): () => void {
  approvalListeners.add(listener)
  return () => { approvalListeners.delete(listener) }
}

function emitApprovalLifecycle(event: ApprovalLifecycleEvent): void {
  for (const listener of [...approvalListeners]) {
    try { listener(event) } catch (error) { console.error('Approval lifecycle listener error:', error) }
  }
}

const requests = new Map<
  string,
  { owner: string; controller?: string; approval: boolean; scope: Scope; sender: WebContents; meta?: PendingApprovalRecord; finish(value: string | null, reason?: string): void }
>()

export function listPendingApprovals(): PendingApprovalRecord[] {
  return [...requests.values()].filter((r) => r.approval && r.meta).map((r) => ({ ...r.meta! }))
}

onApprovalDelegationEnded(owner => {
  for (const request of requests.values()) if (request.owner === owner && request.controller) request.finish(null)
})

export function hasPendingApproval(owner: string): boolean {
  return [...requests.values()].some(request => request.owner === owner && request.approval)
}

// One set of listeners per window, installed before the asynchronous SDK load. A context
// cannot miss a navigation that finishes before that load resolves.
const windows = new WeakMap<WebContents, { ready: boolean; generation: number }>()
function trackWindow(sender: WebContents) {
  let state = windows.get(sender)
  if (state) return state
  state = { ready: !sender.isDestroyed(), generation: 0 }
  windows.set(sender, state)
  const tracked = state
  const suspend = () => {
    tracked.ready = false
    tracked.generation++
    for (const request of requests.values()) if (request.sender === sender) request.finish(null)
  }
  const navigate = (event: Event<WebContentsDidStartNavigationEventParams>) => {
    if (event.isMainFrame && !event.isSameDocument) suspend()
  }
  const ready = () => { tracked.ready = true }
  const destroyed = () => {
    suspend()
    sender.removeListener('did-start-navigation', navigate)
    sender.removeListener('render-process-gone', suspend)
    sender.removeListener('dom-ready', ready)
    sender.removeListener('destroyed', destroyed)
  }
  if (!sender.isDestroyed()) {
    sender.on('did-start-navigation', navigate)
    sender.on('render-process-gone', suspend)
    sender.on('dom-ready', ready)
    sender.once('destroyed', destroyed)
  }
  return state
}
// Loaded lazily so modules that only open dialogs stay importable without Electron's Notification.
let notifications: Promise<typeof import('./approval-notification')> | undefined
function approvalNotifications(update: (module: typeof import('./approval-notification')) => void): void {
  // One shared promise keeps a request's track and retire calls in order.
  notifications ??= import('./approval-notification')
  notifications.then(update).catch((error: unknown) => console.error('Approval notification failed:', error))
}

export function replyExtensionUI(sender: WebContents, id: string, value: string | null, reason?: string): void {
  const request = requests.get(id)
  if (request?.sender === sender && (value === null || typeof value === 'string'))
    request.finish(value, reason)
}

/**
 * Resolves a pending permission approval from an authenticated non-window controller (e.g. mobile
 * Remote Gateway). Strictly scoped to `approval === true` requests so arbitrary UI dialogs cannot
 * be answered remotely; atomic consumption via `finish()` mirrors dismissal back to all windows.
 */
export function replyPendingApproval(id: string, value: string | null, reason?: string): boolean {
  const request = requests.get(id)
  if (!request?.approval) return false
  if (value !== null && typeof value !== 'string') return false
  if (value !== null && request.meta?.options && !request.meta.options.includes(value)) return false
  request.finish(value, reason)
  return !requests.has(id)
}
export function cancelExtensionUI(owner: string, scope?: Scope): void {
  for (const request of requests.values())
    if ((request.owner === owner && (scope === undefined || request.scope === scope)) || (scope === undefined && request.controller === owner)) request.finish(null)
}
export function openMcpUrl(value: string): Promise<void> {
  const url = new URL(value)
  if (url.protocol !== 'https:' && url.protocol !== 'http:')
    throw new Error('Only HTTP(S) authorization URLs are allowed')
  return import('electron').then(({ shell }) => shell.openExternal(url.href))
}
export async function createExtensionUI(
  win: BrowserWindow,
  owner: string,
  scope: Scope = 'extension',
  approvalSource?: ApprovalSource
): Promise<ExtensionUIContext> {
  const sender = win.webContents
  const state = trackWindow(sender)
  const generation = state.generation
  const wasReady = state.ready
  const { theme } = await mcpSdk()
  const createdInDocument = wasReady && state.generation === generation
  const available = () => createdInDocument && state.ready && !win.isDestroyed() && !sender.isDestroyed()
  const send = (event: ExtensionUIEvent) => {
    if (available()) sender.send('extensions:ui', event)
  }
  const prompt = (
    fields: Omit<Extract<ExtensionUIEvent, { kind: 'prompt' }>, 'kind' | 'id' | 'owner'>,
    opts?: { timeout?: number; signal?: AbortSignal },
    onDeny?: (reason: string) => void
  ): Promise<string | undefined> => {
    if (!available() || opts?.signal?.aborted)
      return Promise.resolve(undefined)
    const delegated = fields.approval ? approvalDelegation(owner) : undefined
    const noticeOwner = delegated?.controllerId ?? owner
    const id = randomUUID()
    return new Promise((resolve) => {
      let timer: ReturnType<typeof setTimeout> | undefined
      const cancel = () => finish(null)
      const finish = (value: string | null, reason?: string) => {
        // Invalid/forged choices must not consume a valid request. Both visible cards and native
        // notification actions resolve this single record; delete claims it before any callbacks.
        if (value !== null && fields.options && !fields.options.includes(value)) return
        if (reason !== undefined && (!fields.approval || value !== fields.options?.at(-1) ||
          typeof reason !== 'string' || reason.length > MAX_APPROVAL_REASON_LENGTH)) return
        if (value !== null && delegated) {
          try { delegated.check() } catch { value = null }
        }
        if (!requests.delete(id)) return
        if (timer) clearTimeout(timer)
        opts?.signal?.removeEventListener('abort', cancel)
        send({ kind: 'dismiss', id })
        if (fields.approval) {
          approvalNotifications((module) => module.retireApproval(noticeOwner, id))
          emitApprovalLifecycle({ type: 'resolved', id, owner })
        }
        if (value !== null && reason?.trim()) onDeny?.(reason.trim())
        resolve(
          value !== null && (!fields.options || fields.options.includes(value)) ? value : undefined
        )
      }
      const meta: PendingApprovalRecord | undefined = fields.approval ? {
        id,
        owner,
        controller: delegated?.controllerId,
        title: fields.title,
        message: fields.message,
        options: fields.options,
        createdAt: Date.now()
      } : undefined
      requests.set(id, { owner, controller: delegated?.controllerId, approval: !!fields.approval, scope, sender, meta, finish })
      if (meta) emitApprovalLifecycle({ type: 'created', record: meta })
      opts?.signal?.addEventListener('abort', cancel, { once: true })
      if (opts?.timeout !== undefined) timer = setTimeout(cancel, opts.timeout)
      send({ kind: 'prompt', id, owner, ...fields, ...(delegated ? { approvalController: delegated.controllerId } : {}) })
      if (fields.approval && fields.options) {
        const sourceTitle = delegated
          ? [delegated.sourceTitle ?? `Session ${owner}`, fields.approvalSource?.title].filter(Boolean).join(' / ')
          : fields.approvalSource?.title
        const notice = { id, title: fields.title, options: fields.options, sourceTitle, reply: finish }
        approvalNotifications((module) => module.trackApproval(noticeOwner, win, notice))
      }
    })
  }
  return {
    select: (title, options, opts) => {
      // Pi forwards the options object unchanged, so the permission layer can mark its requests.
      const approval = (opts as ApprovalOptions | undefined)?.approval
      return prompt({ method: 'select', title, options, ...(approval && typeof approval.message === 'string'
        ? { approval: true as const, message: approval.message, ...(approvalSource ? { approvalSource } : {}) } : {}) }, opts, typeof approval?.onDeny === 'function' ? approval.onDeny : undefined)
    },
    confirm: async (title, message, opts) =>
      (await prompt({ method: 'confirm', title, message }, opts)) === 'yes',
    input: (title, placeholder, opts) =>
      prompt({ method: 'input', title, message: placeholder }, opts),
    editor: (title, prefill) => prompt({ method: 'editor', title, prefill }),
    notify: (message, level = 'info') => send({ kind: 'notify', owner, message, level }),
    onTerminalInput: () => () => {},
    setStatus: () => {},
    setWidget: () => {},
    setWorkingMessage: () => {},
    setWorkingVisible: () => {},
    setWorkingIndicator: () => {},
    setHiddenThinkingLabel: () => {},
    setFooter: () => {},
    setHeader: () => {},
    setTitle: () => {},
    async custom<T>() {
      return undefined as T
    },
    pasteToEditor: () => {},
    setEditorText: () => {},
    getEditorText: () => '',
    addAutocompleteProvider: () => {},
    setEditorComponent: () => {},
    getEditorComponent: () => undefined,
    get theme() {
      return theme.theme
    },
    getAllThemes: () => [],
    getTheme: () => undefined,
    setTheme: () => ({ success: false, error: 'Pig owns its theme' }),
    getToolsExpanded: () => false,
    setToolsExpanded: () => {}
  }
}
