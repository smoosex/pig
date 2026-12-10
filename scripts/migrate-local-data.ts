#!/usr/bin/env bun
/**
 * One-off local data migration script after consolidating built-in features into `src/main/features/`
 * and renaming `gen-ui` -> `widgets`.
 *
 * Usage:
 *   bun scripts/migrate-local-data.ts --dry-run
 *   bun scripts/migrate-local-data.ts
 *   bun scripts/migrate-local-data.ts --pig-dir ~/.pig --pig-dir ./.pig
 */
import { existsSync } from 'node:fs'
import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'

const args = process.argv.slice(2)
const dryRun = args.includes('--dry-run')
const skipSessions = args.includes('--skip-sessions')
const explicitDirs: string[] = []
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--pig-dir' && args[i + 1]) {
    explicitDirs.push(resolve(args[++i]!))
  }
}

const pigDirs = explicitDirs.length
  ? [...new Set(explicitDirs)]
  : [...new Set([
      ...(process.env.PIG_DIR ? [resolve(process.env.PIG_DIR)] : []),
      resolve(homedir(), '.pig'),
      resolve(process.cwd(), '.pig')
    ].filter((dir) => existsSync(dir)))]

const piAgentDir = resolve(process.env.PI_CODING_AGENT_DIR || join(homedir(), '.pi', 'agent'))
const log = (msg: string) => console.log(`${dryRun ? '[dry-run] ' : ''}${msg}`)

async function removeIfEmpty(dir: string): Promise<void> {
  if (!existsSync(dir)) return
  const entries = await readdir(dir)
  if (entries.length === 0) {
    log(`rmdir ${dir}`)
    if (!dryRun) await rm(dir, { recursive: true, force: true })
  }
}

async function atomicWrite(file: string, content: string): Promise<void> {
  await mkdir(dirname(file), { recursive: true })
  const temp = `${file}.migrate-${process.pid}.tmp`
  await writeFile(temp, content, { encoding: 'utf8', mode: 0o600 })
  await rename(temp, file)
}

async function migrateReviewSettings(root: string): Promise<void> {
  const target = join(root, 'review-settings.json')
  const legacyDir = join(root, 'plugin-settings')
  const candidates = [
    { file: join(legacyDir, 'pig-review.json'), key: 'pig-review' },
    { file: join(legacyDir, 'pi-review.json'), key: 'pi-review' }
  ]
  const found = candidates.find((c) => existsSync(c.file))
  if (!found) return

  if (!existsSync(target)) {
    const parsed = JSON.parse(await readFile(found.file, 'utf8')) as Record<string, unknown>
    const next: Record<string, unknown> = { ...parsed }
    if (found.key in next) {
      next.review = next[found.key]
      delete next[found.key]
    }
    log(`migrate ${found.file} -> ${target} (namespace "${found.key}" -> "review")`)
    if (!dryRun) await atomicWrite(target, `${JSON.stringify(next, null, 2)}\n`)
  } else {
    log(`skip review write (${target} already exists); cleaning legacy files`)
  }

  for (const c of candidates) {
    if (existsSync(c.file)) {
      log(`rm ${c.file}`)
      if (!dryRun) await rm(c.file, { force: true })
    }
  }
  await removeIfEmpty(legacyDir)
}

async function migrateObservationalMemory(root: string): Promise<void> {
  const legacyDir = join(root, 'plugins', 'observational-memory')
  const targetDir = join(root, 'observational-memory')
  if (!existsSync(legacyDir)) return

  if (!existsSync(targetDir)) {
    log(`mv ${legacyDir} -> ${targetDir}`)
    if (!dryRun) await rename(legacyDir, targetDir)
  } else {
    const legacySettings = join(legacyDir, 'settings.json')
    const targetSettings = join(targetDir, 'settings.json')
    if (existsSync(legacySettings) && !existsSync(targetSettings)) {
      log(`mv ${legacySettings} -> ${targetSettings}`)
      if (!dryRun) await rename(legacySettings, targetSettings)
    } else {
      log(`skip ${legacyDir} (${targetDir} already exists)`)
    }
  }
  await removeIfEmpty(join(root, 'plugins'))
}

async function rewriteWidgetMarkersInFile(file: string): Promise<boolean> {
  const orig = await readFile(file, 'utf8')
  if (!orig.includes('pig:gen-ui-card') && !orig.includes('"genUiCards"')) return false
  const next = orig
    .replaceAll('pig:gen-ui-card', 'pig:widget-card')
    .replaceAll('"genUiCards"', '"widgetCards"')
  if (next === orig) return false
  log(`rewrite widget markers in ${file}`)
  if (!dryRun) await atomicWrite(file, next)
  return true
}

async function walkJsonl(dir: string, out: string[] = []): Promise<string[]> {
  if (!existsSync(dir)) return out
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) await walkJsonl(full, out)
    else if (entry.name.endsWith('.jsonl')) out.push(full)
  }
  return out
}

async function main(): Promise<void> {
  if (!pigDirs.length) {
    console.log('No Pig data directories found. Pass --pig-dir <path> to specify one.')
  }
  for (const root of pigDirs) {
    console.log(`\n=== Pig dir: ${root} ===`)
    await migrateReviewSettings(root)
    await migrateObservationalMemory(root)

    const botJsonl = await walkJsonl(join(root, 'bot'))
    for (const file of botJsonl) await rewriteWidgetMarkersInFile(file)

    const stalePluginsJson = join(root, 'plugins.json')
    if (existsSync(stalePluginsJson)) {
      log(`rm retired ${stalePluginsJson}`)
      if (!dryRun) await rm(stalePluginsJson, { force: true })
    }
  }

  if (!skipSessions) {
    const sessionsDir = join(piAgentDir, 'sessions')
    console.log(`\n=== Pi sessions: ${sessionsDir} ===`)
    const sessionFiles = await walkJsonl(sessionsDir)
    let updated = 0
    for (const file of sessionFiles) {
      if (await rewriteWidgetMarkersInFile(file)) updated++
    }
    log(`scanned ${sessionFiles.length} session files, ${updated} updated`)
  }
  console.log('\nDone.')
}

await main()
