import { CpuAi } from 'lucide-react'
import {
  siAlibabacloud,
  siAnthropic,
  siCloudflare,
  siDeepseek,
  siGithubcopilot,
  siGooglecloud,
  siGooglegemini,
  siHuggingface,
  siKimi,
  siMinimax,
  siMistralai,
  siNvidia,
  siOllama,
  siOpenaigym,
  siOpencode,
  siOpenrouter,
  siQwen,
  siVercel,
  siX,
  type SimpleIcon
} from 'simple-icons'
import type { SessionModelInfo } from '../../ipc/api'

const providerIcons: Record<string, SimpleIcon> = {
  anthropic: siAnthropic,
  openai: siOpenaigym,
  'openai-codex': siOpenaigym,
  google: siGooglegemini,
  'google-ai-ultra': siGooglegemini,
  'google-vertex': siGooglecloud,
  deepseek: siDeepseek,
  nvidia: siNvidia,
  mistral: siMistralai,
  'cloudflare-ai-gateway': siCloudflare,
  'cloudflare-workers-ai': siCloudflare,
  xai: siX,
  openrouter: siOpenrouter,
  'vercel-ai-gateway': siVercel,
  opencode: siOpencode,
  'opencode-go': siOpencode,
  huggingface: siHuggingface,
  kimi: siKimi,
  'kimi-coding': siKimi,
  minimax: siMinimax,
  'minimax-cn': siMinimax,
  'qwen-token-plan': siQwen,
  'alibaba-cloud': siAlibabacloud,
  'github-copilot': siGithubcopilot,
  ollama: siOllama
}

export function inferModelBrandProvider(modelNameOrId: string, fallbackProvider?: string): string | null {
  const lower = modelNameOrId.toLowerCase()
  if (lower.includes('gemini') || lower.includes('gemma')) return 'google'
  if (lower.includes('claude')) return 'anthropic'
  if (/(?:^|[\s/-])(gpt|o[134]|codex)/i.test(lower) || lower.includes('openai')) return 'openai'
  if (lower.includes('deepseek')) return 'deepseek'
  if (lower.includes('qwen')) return 'qwen-token-plan'
  if (lower.includes('kimi') || lower.includes('moonshot')) return 'kimi'
  if (lower.includes('minimax')) return 'minimax'
  if (lower.includes('mistral') || lower.includes('codestral')) return 'mistral'
  if (lower.includes('grok')) return 'xai'
  if (fallbackProvider === 'agy') return 'google'
  if (fallbackProvider === 'codex') return 'openai'
  if (fallbackProvider === 'claude') return 'anthropic'
  return fallbackProvider ?? null
}

export function ModelBrandIcon({
  model,
  provider
}: {
  model?: Pick<SessionModelInfo, 'provider'> | null
  provider?: string | null
}) {
  const key = (provider ?? model?.provider)?.toLowerCase()
  const icon = key ? providerIcons[key] : undefined
  if (!icon) return <CpuAi data-icon="inline-start" />
  return (
    <svg
      data-icon="inline-start"
      data-brand={icon.slug}
      aria-hidden="true"
      viewBox="0 0 24 24"
      fill="currentColor"
    >
      <path d={icon.path} />
    </svg>
  )
}
