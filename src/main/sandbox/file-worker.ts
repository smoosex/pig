/** Executes built-in file tools inside the OS sandbox; never loads sessions or user extensions. */
import { readFileSync } from 'node:fs'
import { dirname, isAbsolute, join } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath, pathToFileURL } from 'node:url'

interface WorkerInput {
  id?: number
  name: string
  cwd: string
  params: Record<string, unknown>
  runtime: { agentDir: string }
}

type ToolFactory = (cwd: string) => {
  execute(
    id: string,
    params: never,
    signal?: AbortSignal,
    onUpdate?: undefined,
    ctx?: never
  ): Promise<unknown>
}

const TOOL_MODULES = {
  read: ['core/tools/read.js', 'createReadToolDefinition'],
  write: ['core/tools/write.js', 'createWriteToolDefinition'],
  edit: ['core/tools/edit.js', 'createEditToolDefinition'],
  grep: ['core/tools/grep.js', 'createGrepToolDefinition'],
  find: ['core/tools/find.js', 'createFindToolDefinition'],
  ls: ['core/tools/ls.js', 'createLsToolDefinition']
} as const

console.log = console.error
console.info = console.error
process.env.PI_OFFLINE = '1'

let configuredAgentDir: string | undefined
let sdkRoot: string | undefined
let getToolPathCache: ((name: string) => string | null) | undefined
const factories = new Map<string, ToolFactory>()

function resolveSdkRoot(): string {
  sdkRoot ??= dirname(fileURLToPath(import.meta.resolve('@earendil-works/pi-coding-agent')))
  return sdkRoot
}

async function loadFactory(name: keyof typeof TOOL_MODULES): Promise<ToolFactory> {
  const existing = factories.get(name)
  if (existing) return existing
  const [relPath, exportName] = TOOL_MODULES[name]
  const mod = (await import(pathToFileURL(join(resolveSdkRoot(), relPath)).href)) as Record<string, ToolFactory>
  const factory = mod[exportName]!
  factories.set(name, factory)
  return factory
}

async function ensureSearchBinary(name: 'grep' | 'find', agentDir: string): Promise<void> {
  if (!getToolPathCache) {
    const managerPath = join(resolveSdkRoot(), 'utils/tools-manager.js')
    const mod = (await import(pathToFileURL(managerPath).href)) as { getToolPath(tool: string): string | null }
    getToolPathCache = mod.getToolPath
  }
  const binary = name === 'grep' ? 'rg' : 'fd'
  if (!getToolPathCache(binary)) {
    throw new Error(
      `Sandboxed search requires ${binary}. Install ripgrep/fd on PATH or in ${join(agentDir, 'bin')}; automatic downloads are disabled in file workers.`
    )
  }
}

async function executeInput(input: WorkerInput): Promise<unknown> {
  if (!input.runtime || typeof input.runtime.agentDir !== 'string' || !isAbsolute(input.runtime.agentDir)) {
    throw new Error('Invalid sandboxed file runtime')
  }
  // Only the trusted host supplies runtime configuration, separately from user/tool parameters. Set
  // this before importing SDK modules: tools-manager captures its managed-bin directory at import.
  if (configuredAgentDir === undefined) {
    configuredAgentDir = input.runtime.agentDir
    process.env.PI_CODING_AGENT_DIR = configuredAgentDir
  } else if (configuredAgentDir !== input.runtime.agentDir) {
    throw new Error('Sandboxed worker agentDir mismatch')
  }
  if (!Object.hasOwn(TOOL_MODULES, input.name) || typeof input.cwd !== 'string') {
    throw new Error('Invalid sandboxed file operation')
  }
  const toolName = input.name as keyof typeof TOOL_MODULES
  if (toolName === 'grep' || toolName === 'find') {
    await ensureSearchBinary(toolName, configuredAgentDir)
  }
  const createTool = await loadFactory(toolName)
  const tool = createTool(input.cwd)
  return await tool.execute('file', input.params as never, undefined, undefined, { cwd: input.cwd } as never)
}

function writeLine(line: string): Promise<void> {
  return new Promise((resolve, reject) => {
    process.stdout.write(line, (error) => (error ? reject(error) : resolve()))
  })
}

if (process.argv.includes('--daemon')) {
  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity })
  for await (const raw of rl) {
    if (!raw.trim()) continue
    let id = 0
    try {
      const input = JSON.parse(raw) as WorkerInput
      id = typeof input.id === 'number' ? input.id : 0
      const result = await executeInput(input)
      await writeLine(`${JSON.stringify({ id, ok: true, result })}\n`)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      await writeLine(`${JSON.stringify({ id, ok: false, error: message })}\n`)
    }
  }
} else {
  const input = JSON.parse(readFileSync(0, 'utf8')) as WorkerInput
  const result = await executeInput(input)
  await writeLine(JSON.stringify(result))
}
