/** Builds the SDK runtime of a Pig session: inline built-in features, Pig tools, and optional isolated resources (e.g. Bot). */
import { createAgentSession, getAgentDir, type AgentSession, type ExtensionFactory, type ExtensionUIContext, type InlineExtension, type ResourceLoader, type SessionManager } from '@earendil-works/pi-coding-agent'
import { createIsolatedResourceLoader, createNoExtensionsResourceLoader, sessionResourceSettings } from './session-resources'
import { startModelRuntime } from './model-settings'
import { createPigDocsExtension, type PigDocsSurface } from './pig-docs'
import { pigIdentityExtension } from './pig-identity'
import { buildFeatureExtensions, inlineFeaturePath, isBuiltInFeaturePath, type FeatureId } from '../features/registry'
import { conversationFeatureFactories } from '../features/runtime'
import { permissionsExtension, type PermissionOptions } from '../permissions/extension'
import { runtimePermissionMode } from './managed-overlay'
import { restrictPermissionMode } from '../permissions/mode'
import type { PermissionMode } from '../../shared/permissions'
import { sessionToolFactory } from './tool-resources'
import { SESSION_TOOLS_EXTENSION } from '../permissions/mcp'

export class SessionResourceError extends Error { readonly code = 'ERR_SESSION_RESOURCES_UNAVAILABLE' }

export function assertExtensionResources(loader: ResourceLoader): void {
  const errors = loader.getExtensions().errors
  if (errors.length) throw new SessionResourceError(errors.map((item) => `${item.path}: ${item.error}`).join('\n'))
}

export async function createSessionRuntime(
  cwd: string,
  sessionManager: SessionManager,
  featureIds: readonly FeatureId[] | (() => readonly FeatureId[]),
  appendSystemPrompt?: string[],
  options: Pick<NonNullable<Parameters<typeof createIsolatedResourceLoader>[1]>, 'onSkillBase'> & {
    /** Superset of built-in features that may become active on reload (e.g. after Bot takeover). */
    candidateFeatures?: readonly FeatureId[]
    toolPreferences?: Parameters<typeof sessionToolFactory>[2]
    /** Subagents exclude human-conversation identity, persona and observational memory. */
    identity?: boolean
    /** Re-evaluated when the loader constructs extensions, including after takeover. */
    conversationFeatures?: () => boolean
    /** Extra inline extensions injected into this session runtime (e.g. Bot tools & prompt). */
    extraExtensions?: Array<ExtensionFactory | InlineExtension>
    /** Non-project scratch workspace (e.g. Bot main session): exclude ancestor repo AGENTS.md and project skills. */
    isolatedWorkspace?: boolean
    /** Subagents share the parent's grants, but may never exceed their launch mode. */
    permissions?: { sessionId: string; mode: PermissionMode; approvalUI?: Pick<ExtensionUIContext, 'select'>; signal?: AbortSignal }
  } = {}
): Promise<AgentSession> {
  const settingsManager = sessionResourceSettings(cwd, getAgentDir())
  const sessionId = sessionManager.getSessionId()
  const inherited = options.permissions
  const permissionOptions: PermissionOptions = {
    cwd, settingsManager,
    sessionId: inherited?.sessionId ?? sessionId,
    approvalUI: inherited?.approvalUI,
    signal: inherited?.signal,
    mcpAtExecution: true,
    // A child retains its launch-time ceiling and also follows later parent restrictions.
    mode: inherited
      ? () => restrictPermissionMode(inherited.mode, runtimePermissionMode(inherited.sessionId))
      : () => runtimePermissionMode(sessionId)
  }
  const permissions = permissionsExtension(permissionOptions)
  const readFeatureIds = typeof featureIds === 'function' ? featureIds : () => featureIds
  const initialFeatures = readFeatureIds()
  const candidates = options.candidateFeatures
    ? [...new Set([...options.candidateFeatures, ...initialFeatures])]
    : [...initialFeatures]
  const docsSurface: PigDocsSurface =
    options.identity === false ? 'subagent' : initialFeatures.includes('settings') ? 'bot' : 'workspace'
  const resources = {
    onSkillBase: options.onSkillBase,
    settingsManager,
    sessionId,
    extensionsOverride: (base: ReturnType<ResourceLoader['getExtensions']>) => {
      const activePaths = new Set(readFeatureIds().map(inlineFeaturePath))
      return {
        ...base,
        extensions: base.extensions.filter((ext) => !isBuiltInFeaturePath(ext.path) || activePaths.has(ext.path))
      }
    },
    extensionFactories: [
      createPigDocsExtension(docsSurface),
      permissions,
      ...buildFeatureExtensions(readFeatureIds, candidates),
      ...(options.identity === false ? [] : [
        ...conversationFeatureFactories({ cwd, isolatedWorkspace: options.isolatedWorkspace, permissions: permissionOptions }).map((extension) => {
          const { name, factory } = typeof extension === 'function' ? { name: extension.name, factory: extension } : extension
          return { name, factory: async (pi: Parameters<ExtensionFactory>[0]) => {
            if (options.conversationFeatures?.() !== false) await factory(pi)
          } }
        }),
        pigIdentityExtension
      ]),
      { name: SESSION_TOOLS_EXTENSION, factory: sessionToolFactory(cwd, sessionId, options.toolPreferences, permissionOptions) },
      ...(options.extraExtensions ?? [])
    ],
    appendSystemPrompt
  }
  const resourceLoader = options.isolatedWorkspace
    ? await createIsolatedResourceLoader(cwd, resources)
    : await createNoExtensionsResourceLoader(cwd, resources)
  assertExtensionResources(resourceLoader)
  const result = await createAgentSession({
    cwd,
    sessionManager,
    modelRuntime: await startModelRuntime(),
    settingsManager,
    resourceLoader
  })
  return result.session
}
