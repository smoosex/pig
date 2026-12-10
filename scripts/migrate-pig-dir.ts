/**
 * Standalone, idempotent migration script for consolidating legacy flat `$PIG_DIR` files into
 * the current directory layout (`settings.json`, `mcp/`, `skills/`, `kanban/`).
 *
 * Usage:
 *   bun scripts/migrate-pig-dir.ts [--dry-run] [dir1 dir2 ...]
 *
 * Defaults to `$PIG_DIR` if set, otherwise `~/.pig`.
 * Never overwrites conflicting target files, never overwrites malformed JSON, and never prints file contents.
 */
import { randomUUID } from 'node:crypto'
import { chmod, lstat, mkdir, readdir, readFile, rename, rmdir, unlink, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'

interface Stats {
  moved: number
  mergedSettings: number
  removedEmpty: number
  conflicts: number
  errors: number
}

interface MoveEntry {
  from: string
  to: string
  kind: 'file' | 'dir'
}

interface LegacySettingsSpec {
  file: string
  namespace: 'fileMemory' | 'review' | 'observational-memory' | 'subagents'
  /** True when the legacy file wrapped its value under `{ [namespace]: value }`; false when the file root is the value. */
  wrapped: boolean
  cleanupEmptyParent?: boolean
}

const LEGACY_SETTINGS: readonly LegacySettingsSpec[] = [
  { file: 'memory-settings.json', namespace: 'fileMemory', wrapped: true },
  { file: 'review-settings.json', namespace: 'review', wrapped: true },
  { file: join('observational-memory', 'settings.json'), namespace: 'observational-memory', wrapped: true, cleanupEmptyParent: true },
  { file: 'subagent-settings.json', namespace: 'subagents', wrapped: false }
]

const DIRECT_MOVES: readonly MoveEntry[] = [
  { from: 'mcp.json', to: join('mcp', 'mcp.json'), kind: 'file' },
  { from: 'mcp-auth.json', to: join('mcp', 'mcp-auth.json'), kind: 'file' },
  { from: 'mcp-icons.json', to: join('mcp', 'mcp-icons.json'), kind: 'file' },
  { from: 'mcp-icons', to: join('mcp', 'icons'), kind: 'dir' },
  { from: 'mcp.log', to: join('mcp', 'mcp.log'), kind: 'file' },
  { from: 'skills.json', to: join('skills', 'registry.json'), kind: 'file' },
  { from: 'skill-backups', to: join('skills', 'backups'), kind: 'dir' },
  { from: 'kanban.json', to: join('kanban', 'kanban.json'), kind: 'file' },
  { from: 'kanban-images', to: join('kanban', 'images'), kind: 'dir' }
]

const SKILLS_RESERVED = new Set(['installed', 'backups', 'registry.json', '.DS_Store'])

function isErrno(error: unknown, code: string): boolean {
  return !!error && typeof error === 'object' && (error as NodeJS.ErrnoException).code === code
}

async function statOrNull(path: string) {
  try {
    return await lstat(path)
  } catch (error) {
    if (isErrno(error, 'ENOENT')) return null
    throw error
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

async function writeJsonAtomic(path: string, value: Record<string, unknown>): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  const temp = `${path}.${process.pid}.${randomUUID()}.tmp`
  const payload = `${JSON.stringify(value, null, 2)}\n`
  try {
    await writeFile(temp, payload, { encoding: 'utf8', mode: 0o600 })
    if (process.platform !== 'win32') await chmod(temp, 0o600)
    await rename(temp, path)
  } catch (error) {
    await unlink(temp).catch(() => {})
    throw error
  }
}

async function readJsonObjectStrict(path: string): Promise<Record<string, unknown>> {
  const raw = await readFile(path, 'utf8')
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new Error('malformed JSON')
  }
  if (!isPlainObject(parsed)) {
    throw new Error('root is not a JSON object')
  }
  return parsed
}

async function removeDirIfEmpty(path: string, root: string, dryRun: boolean, stats: Stats): Promise<void> {
  const info = await statOrNull(path)
  if (!info || !info.isDirectory()) return
  const entries = await readdir(path)
  if (entries.length > 0) return
  console.log(`  [${dryRun ? 'dry-run:rmdir' : 'rmdir'}] ${relative(root, path)} (empty)`)
  if (!dryRun) await rmdir(path)
  stats.removedEmpty++
}

async function movePath(
  root: string,
  from: string,
  to: string,
  expectedKind: 'file' | 'dir' | 'any',
  dryRun: boolean,
  stats: Stats
): Promise<void> {
  const srcStat = await statOrNull(from)
  if (!srcStat) return

  const relFrom = relative(root, from)
  const relTo = relative(root, to)

  if (expectedKind === 'file' && srcStat.isDirectory()) {
    console.error(`  [error] expected file at ${relFrom}, found directory`)
    stats.errors++
    return
  }
  if (expectedKind === 'dir' && !srcStat.isDirectory()) {
    console.error(`  [error] expected directory at ${relFrom}, found non-directory`)
    stats.errors++
    return
  }

  const dstStat = await statOrNull(to)
  if (!dstStat) {
    console.log(`  [${dryRun ? 'dry-run:move' : 'move'}] ${relFrom} -> ${relTo}`)
    if (!dryRun) {
      await mkdir(dirname(to), { recursive: true })
      await rename(from, to)
    }
    stats.moved++
    return
  }

  // Merge non-conflicting directory entries if both source and target are directories.
  if (srcStat.isDirectory() && dstStat.isDirectory()) {
    const srcEntries = await readdir(from)
    if (srcEntries.length === 0) {
      await removeDirIfEmpty(from, root, dryRun, stats)
      return
    }
    const dstEntries = await readdir(to)
    if (dstEntries.length === 0) {
      console.log(`  [${dryRun ? 'dry-run:move' : 'move'}] ${relFrom} -> ${relTo} (replacing empty dir)`)
      if (!dryRun) {
        await rmdir(to)
        await rename(from, to)
      }
      stats.moved++
      return
    }
    for (const entry of srcEntries) {
      await movePath(root, join(from, entry), join(to, entry), 'any', dryRun, stats)
    }
    if (!dryRun) await removeDirIfEmpty(from, root, false, stats)
    return
  }

  console.warn(`  [conflict] skipped ${relFrom} -> ${relTo} (target already exists)`)
  stats.conflicts++
}

async function migrateLegacyFeatureSettings(root: string, dryRun: boolean, stats: Stats): Promise<void> {
  const present: Array<{ spec: LegacySettingsSpec; fullPath: string }> = []
  for (const spec of LEGACY_SETTINGS) {
    const fullPath = join(root, spec.file)
    const info = await statOrNull(fullPath)
    if (!info) continue
    if (info.isDirectory()) {
      console.error(`  [error] expected file at ${spec.file}, found directory`)
      stats.errors++
      continue
    }
    present.push({ spec, fullPath })
  }
  if (present.length === 0) return

  const settingsPath = join(root, 'settings.json')
  const settingsStat = await statOrNull(settingsPath)
  let settings: Record<string, unknown> = {}
  if (settingsStat) {
    if (settingsStat.isDirectory()) {
      console.error('  [error] settings.json is a directory; skipping feature settings merge')
      stats.errors++
      return
    }
    try {
      settings = await readJsonObjectStrict(settingsPath)
    } catch (error) {
      console.error(`  [error] settings.json is invalid (${(error as Error).message}); skipping feature settings merge`)
      stats.errors++
      return
    }
  }

  let dirty = false
  const toDelete: Array<{ spec: LegacySettingsSpec; fullPath: string }> = []

  for (const item of present) {
    const { spec, fullPath } = item
    let parsed: Record<string, unknown>
    try {
      parsed = await readJsonObjectStrict(fullPath)
    } catch (error) {
      console.error(`  [error] ${spec.file} is invalid (${(error as Error).message}); left untouched`)
      stats.errors++
      continue
    }

    const value = spec.wrapped ? parsed[spec.namespace] : parsed
    const hasValue = spec.wrapped
      ? value !== undefined
      : Object.keys(parsed).length > 0

    if (!hasValue) {
      console.log(`  [${dryRun ? 'dry-run:remove' : 'remove'}] ${spec.file} (empty legacy settings)`)
      toDelete.push(item)
      stats.removedEmpty++
      continue
    }

    if (spec.namespace in settings && settings[spec.namespace] !== undefined) {
      console.warn(`  [conflict] skipped ${spec.file} -> settings.json#${spec.namespace} (namespace already present)`)
      stats.conflicts++
      continue
    }

    console.log(`  [${dryRun ? 'dry-run:merge' : 'merge'}] ${spec.file} -> settings.json#${spec.namespace}`)
    settings[spec.namespace] = value
    dirty = true
    toDelete.push(item)
    stats.mergedSettings++
  }

  if (dirty && !dryRun) {
    await writeJsonAtomic(settingsPath, settings)
  }

  for (const { spec, fullPath } of toDelete) {
    if (!dryRun) await unlink(fullPath)
    if (spec.cleanupEmptyParent) {
      await removeDirIfEmpty(dirname(fullPath), root, dryRun, stats)
    }
  }
}

async function migrateSkillsInstalled(root: string, dryRun: boolean, stats: Stats): Promise<void> {
  const skillsDir = join(root, 'skills')
  const info = await statOrNull(skillsDir)
  if (!info) return
  if (!info.isDirectory()) {
    console.error('  [error] skills is not a directory')
    stats.errors++
    return
  }

  const entries = (await readdir(skillsDir)).filter((entry) => !SKILLS_RESERVED.has(entry))
  if (entries.length === 0) return

  const installedDir = join(skillsDir, 'installed')
  for (const entry of entries) {
    await movePath(root, join(skillsDir, entry), join(installedDir, entry), 'any', dryRun, stats)
  }
}

async function migratePigDir(targetDir: string, dryRun: boolean): Promise<Stats> {
  const root = resolve(targetDir)
  const stats: Stats = { moved: 0, mergedSettings: 0, removedEmpty: 0, conflicts: 0, errors: 0 }
  console.log(`\n==> ${root}${dryRun ? ' (dry-run)' : ''}`)

  const info = await statOrNull(root)
  if (!info) {
    console.log('  [skip] directory does not exist')
    return stats
  }
  if (!info.isDirectory()) {
    console.error('  [error] path is not a directory')
    stats.errors++
    return stats
  }

  await migrateLegacyFeatureSettings(root, dryRun, stats)
  // Move existing `skills/<uuid>/` copies into `skills/installed/` before moving `skills.json` and `skill-backups/`.
  await migrateSkillsInstalled(root, dryRun, stats)

  for (const entry of DIRECT_MOVES) {
    await movePath(root, join(root, entry.from), join(root, entry.to), entry.kind, dryRun, stats)
  }

  if (stats.moved === 0 && stats.mergedSettings === 0 && stats.removedEmpty === 0 && stats.conflicts === 0 && stats.errors === 0) {
    console.log('  [ok] already up to date')
  } else {
    console.log(
      `  [summary] moved=${stats.moved} mergedSettings=${stats.mergedSettings} removedEmpty=${stats.removedEmpty} conflicts=${stats.conflicts} errors=${stats.errors}`
    )
  }
  return stats
}

function usage(): void {
  console.log(`Usage: bun scripts/migrate-pig-dir.ts [--dry-run] [dir1 dir2 ...]

Migrates legacy flat files under each Pig data directory:
  - memory-settings.json / review-settings.json / subagent-settings.json / observational-memory/settings.json -> settings.json
  - mcp.json, mcp-auth.json, mcp-icons.json, mcp-icons/, mcp.log -> mcp/
  - skills/<uuid>/, skills.json, skill-backups/ -> skills/{installed/,registry.json,backups/}
  - kanban.json, kanban-images/ -> kanban/{kanban.json,images/}

Defaults to $PIG_DIR if set, otherwise ~/.pig.`)
}

async function main(): Promise<void> {
  const args = process.argv.slice(2)
  let dryRun = false
  const dirs: string[] = []

  for (const arg of args) {
    if (arg === '--dry-run' || arg === '-n') dryRun = true
    else if (arg === '--help' || arg === '-h') {
      usage()
      return
    } else if (arg.startsWith('-')) {
      console.error(`Unknown option: ${arg}`)
      usage()
      process.exitCode = 1
      return
    } else {
      dirs.push(arg)
    }
  }

  const targets = dirs.length > 0 ? dirs : [process.env.PIG_DIR || join(homedir(), '.pig')]
  let totalConflicts = 0
  let totalErrors = 0

  for (const dir of targets) {
    const stats = await migratePigDir(dir, dryRun)
    totalConflicts += stats.conflicts
    totalErrors += stats.errors
  }

  if (totalErrors > 0 || totalConflicts > 0) {
    process.exitCode = 1
  }
}

await main()
