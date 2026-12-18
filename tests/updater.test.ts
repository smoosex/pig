import { describe, expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AppUpdaterService, parseHdiutilInfo, WINDOWS_NSIS_UPDATE_ARGS, type UpdaterFetch } from '../src/main/updater/service'
import {
  hasVisibleUpdate,
  isAllowedDownloadRedirectUrl,
  isAllowedReleaseDownloadUrl,
  isAllowedReleasePageUrl,
  isNewerStableVersion,
  localizedReleaseNotes,
  parseBilingualReleaseBody,
  parseSha256Sums,
  selectPlatformAsset,
  type UpdatePreferences
} from '../src/shared/updater'

function withTempDir<T>(fn: (dir: string) => Promise<T> | T): Promise<T> {
  const dir = mkdtempSync(join(tmpdir(), 'pig-updater-test-'))
  return Promise.resolve()
    .then(() => fn(dir))
    .finally(() => rmSync(dir, { recursive: true, force: true }))
}

function sha256Hex(content: string | Uint8Array): string {
  return createHash('sha256').update(content).digest('hex')
}

const SAMPLE_RELEASE_BODY = `## What's New

### Added
- In-app updater with SHA-256 verification.

---

## 更新内容

### 新增
- 支持应用内检查更新与 SHA-256 校验。

---

**Full Changelog**: https://github.com/smoosex/pig/compare/v0.0.5...v0.0.6

---

### Downloads

#### macOS
- Pig-0.0.6-arm64.dmg
`

function makeGitHubRelease(version: string, options?: { prerelease?: boolean; body?: string }) {
  return {
    tag_name: `v${version}`,
    html_url: `https://github.com/smoosex/pig/releases/tag/v${version}`,
    published_at: '2026-12-20T08:00:00Z',
    draft: false,
    prerelease: options?.prerelease ?? false,
    body: options?.body ?? SAMPLE_RELEASE_BODY,
    assets: [
      {
        name: `Pig-${version}-arm64.dmg`,
        browser_download_url: `https://github.com/smoosex/pig/releases/download/v${version}/Pig-${version}-arm64.dmg`,
        size: 16
      },
      {
        name: `Pig-${version}-x64.dmg`,
        browser_download_url: `https://github.com/smoosex/pig/releases/download/v${version}/Pig-${version}-x64.dmg`,
        size: 16
      },
      {
        name: `Pig-${version}-win-x64-setup.exe`,
        browser_download_url: `https://github.com/smoosex/pig/releases/download/v${version}/Pig-${version}-win-x64-setup.exe`,
        size: 16
      },
      {
        name: `Pig-${version}-win-arm64-setup.exe`,
        browser_download_url: `https://github.com/smoosex/pig/releases/download/v${version}/Pig-${version}-win-arm64-setup.exe`,
        size: 16
      },
      {
        name: 'SHA256SUMS.txt',
        browser_download_url: `https://github.com/smoosex/pig/releases/download/v${version}/SHA256SUMS.txt`,
        size: 256
      }
    ]
  }
}

describe('shared updater helpers', () => {
  test('compares stable versions only and rejects prereleases', () => {
    expect(isNewerStableVersion('0.0.6', '0.0.5')).toBe(true)
    expect(isNewerStableVersion('v0.1.0', '0.0.9')).toBe(true)
    expect(isNewerStableVersion('0.0.5', '0.0.5')).toBe(false)
    expect(isNewerStableVersion('0.0.4', '0.0.5')).toBe(false)
    expect(isNewerStableVersion('0.0.6-beta.1', '0.0.5')).toBe(false)
    expect(isNewerStableVersion('0.0.6', '0.0.6-beta.1')).toBe(true)
  })

  test('parses bilingual GitHub release notes and strips Downloads/Full Changelog footer', () => {
    const notes = parseBilingualReleaseBody(SAMPLE_RELEASE_BODY)
    expect(notes.en).toBe('### Added\n- In-app updater with SHA-256 verification.')
    expect(notes.zh).toBe('### 新增\n- 支持应用内检查更新与 SHA-256 校验。')
    expect(localizedReleaseNotes(notes, 'zh')).toBe(notes.zh)
    expect(localizedReleaseNotes(notes, 'en')).toBe(notes.en)
    expect(notes.en).not.toContain('Downloads')
    expect(notes.zh).not.toContain('Full Changelog')

    const legacy = parseBilingualReleaseBody('Simple legacy notes\n\n### Downloads\n- file.dmg')
    expect(legacy.en).toBe('')
    expect(legacy.zh).toBe('')
    expect(localizedReleaseNotes(legacy, 'zh')).toBe('Simple legacy notes')
  })

  test('validates GitHub release URLs, redirect hosts, platform assets, and SHA256SUMS', () => {
    expect(isAllowedReleasePageUrl('https://github.com/smoosex/pig/releases/tag/v0.0.6')).toBe(true)
    expect(isAllowedReleasePageUrl('https://evil.example/smoosex/pig/releases/tag/v0.0.6')).toBe(false)
    expect(isAllowedReleaseDownloadUrl('https://github.com/smoosex/pig/releases/download/v0.0.6/Pig-0.0.6-arm64.dmg')).toBe(true)
    expect(isAllowedReleaseDownloadUrl('http://github.com/smoosex/pig/releases/download/v0.0.6/Pig-0.0.6-arm64.dmg')).toBe(false)
    expect(isAllowedDownloadRedirectUrl('https://objects.githubusercontent.com/github-production-release-asset/foo')).toBe(true)
    expect(isAllowedDownloadRedirectUrl('https://evil.example/payload.exe')).toBe(false)

    const assets = makeGitHubRelease('0.0.6').assets
    expect(selectPlatformAsset(assets, 'darwin', 'arm64').asset?.name).toBe('Pig-0.0.6-arm64.dmg')
    expect(selectPlatformAsset(assets, 'darwin', 'x64').asset?.name).toBe('Pig-0.0.6-x64.dmg')
    expect(selectPlatformAsset(assets, 'win32', 'x64').asset?.name).toBe('Pig-0.0.6-win-x64-setup.exe')
    expect(selectPlatformAsset(assets, 'win32', 'arm64').asset?.name).toBe('Pig-0.0.6-win-arm64-setup.exe')
    expect(selectPlatformAsset(assets, 'linux', 'x64').asset).toBeNull()

    const sums = parseSha256Sums(
      'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa  Pig-0.0.6-arm64.dmg\n' +
      'BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB *./Pig-0.0.6-win-x64-setup.exe\n'
    )
    expect(sums.get('Pig-0.0.6-arm64.dmg')).toBe('a'.repeat(64))
    expect(sums.get('Pig-0.0.6-win-x64-setup.exe')).toBe('b'.repeat(64))
  })
})

describe('AppUpdaterService', () => {
  test('checks with ETag caching, downloads with redirect+SHA-256 verification, and opens macOS DMG', async () => {
    await withTempDir(async (dir) => {
      const dmgBytes = new TextEncoder().encode('fake-dmg-payload')
      const dmgSha = sha256Hex(dmgBytes)
      const checksumText = `${dmgSha}  Pig-0.0.6-arm64.dmg\n`
      let apiHits = 0
      let dmgDownloads = 0
      let quitRequested = 0
      const launched: Array<{ path: string; mode: string }> = []
      let prefs: UpdatePreferences = { autoCheck: true, skippedVersion: null }

      const fetchImpl: UpdaterFetch = async (input, init) => {
        const url = String(input)
        if (url.includes('/releases/latest')) {
          apiHits += 1
          const reqHeaders = new Headers(init?.headers)
          if (reqHeaders.get('if-none-match') === '"etag-006"') {
            return new Response(null, { status: 304 })
          }
          return new Response(JSON.stringify(makeGitHubRelease('0.0.6')), {
            status: 200,
            headers: { 'content-type': 'application/json', etag: '"etag-006"' }
          })
        }
        if (url.endsWith('/SHA256SUMS.txt')) {
          return new Response(checksumText, { status: 200 })
        }
        if (url.includes('github.com/smoosex/pig/releases/download/') && url.endsWith('.dmg')) {
          return new Response(null, {
            status: 302,
            headers: { location: 'https://objects.githubusercontent.com/assets/Pig-0.0.6-arm64.dmg' }
          })
        }
        if (url === 'https://objects.githubusercontent.com/assets/Pig-0.0.6-arm64.dmg') {
          dmgDownloads += 1
          return new Response(dmgBytes, {
            status: 200,
            headers: { 'content-length': String(dmgBytes.byteLength) }
          })
        }
        return new Response('not found', { status: 404 })
      }

      const service = new AppUpdaterService({
        currentVersion: '0.0.5',
        platform: 'darwin',
        arch: 'arm64',
        updatesDir: () => join(dir, 'updates'),
        fetchImpl,
        loadPreferences: async () => prefs,
        savePreferences: async (patch) => {
          prefs = { ...prefs, ...patch }
          return prefs
        },
        requestAppQuit: () => { quitRequested += 1 },
        spawnInstaller: (filePath, mode) => { launched.push({ path: filePath, mode }) }
      })

      // First check discovers v0.0.6 and never auto-downloads.
      const available = await service.check(true)
      expect(available.status).toBe('available')
      expect(available.installMode).toBe('macos-dmg')
      expect(available.release?.version).toBe('0.0.6')
      expect(available.release?.notes.zh).toContain('SHA-256')
      expect(dmgDownloads).toBe(0)
      expect(hasVisibleUpdate(available)).toBe(true)

      // Second check sends ETag and handles 304 seamlessly.
      const rechecked = await service.check(true)
      expect(apiHits).toBe(2)
      expect(rechecked.status).toBe('available')

      // Skipping hides badge visibility without deleting release info.
      const skipped = await service.skipVersion('0.0.6')
      expect(hasVisibleUpdate(skipped)).toBe(false)

      // Explicit user download verifies SHA-256 and saves file.
      const downloaded = await service.download()
      expect(downloaded.status).toBe('downloaded')
      expect(downloaded.downloadedPath).toBeTruthy()
      expect(existsSync(downloaded.downloadedPath!)).toBe(true)
      expect(dmgDownloads).toBe(1)

      // Disk tampering after download is caught before quitting/opening DMG.
      writeFileSync(downloaded.downloadedPath!, 'tampered-bytes')
      await expect(service.install()).rejects.toThrow(/integrity check/)
      expect(quitRequested).toBe(0)

      // Re-download restores verified file; installing on macOS requests graceful quit and arms DMG launch.
      const redownloaded = await service.download()
      expect(redownloaded.status).toBe('downloaded')
      await service.install()
      expect(quitRequested).toBe(1)
      expect(service.launchPendingInstaller()).toBe(true)
      expect(launched).toEqual([{ path: redownloaded.downloadedPath!, mode: 'macos-dmg' }])
      expect(service.launchPendingInstaller()).toBe(false)
    })
  })

  test('rejects checksum mismatch, blocks untrusted redirects, and respects Windows quit confirmation', async () => {
    await withTempDir(async (dir) => {
      const exeBytes = new TextEncoder().encode('fake-nsis-installer')
      const validSha = sha256Hex(exeBytes)
      let badChecksum = true
      let badRedirect = false
      let confirmAnswer = false
      let quitRequested = 0
      const launched: string[] = []

      const fetchImpl: UpdaterFetch = async (input) => {
        const url = String(input)
        if (url.includes('/releases/latest')) {
          return new Response(JSON.stringify(makeGitHubRelease('0.0.6')), {
            status: 200,
            headers: { 'content-type': 'application/json' }
          })
        }
        if (url.endsWith('/SHA256SUMS.txt')) {
          const hash = badChecksum ? '0'.repeat(64) : validSha
          return new Response(`${hash}  Pig-0.0.6-win-x64-setup.exe\n`, { status: 200 })
        }
        if (url.endsWith('.exe')) {
          if (badRedirect) {
            return new Response(null, { status: 302, headers: { location: 'https://evil.example/drop.exe' } })
          }
          return new Response(exeBytes, {
            status: 200,
            headers: { 'content-length': String(exeBytes.byteLength) }
          })
        }
        return new Response('not found', { status: 404 })
      }

      const service = new AppUpdaterService({
        currentVersion: '0.0.5',
        platform: 'win32',
        arch: 'x64',
        updatesDir: () => join(dir, 'updates'),
        fetchImpl,
        loadPreferences: async () => ({ autoCheck: true, skippedVersion: null }),
        savePreferences: async (patch) => ({ autoCheck: patch.autoCheck ?? true, skippedVersion: patch.skippedVersion ?? null }),
        confirmQuitForUpdate: async () => confirmAnswer,
        requestAppQuit: () => { quitRequested += 1 },
        spawnInstaller: (filePath) => { launched.push(filePath) }
      })

      await service.check(true)

      // Checksum mismatch deletes partial file and reports error.
      const failedChecksum = await service.download()
      expect(failedChecksum.status).toBe('available')
      expect(failedChecksum.error).toMatch(/Checksum verification failed/)
      expect(existsSync(join(dir, 'updates', '0.0.6', 'Pig-0.0.6-win-x64-setup.exe'))).toBe(false)

      // Untrusted redirect host is blocked before downloading.
      badChecksum = false
      badRedirect = true
      const failedRedirect = await service.download()
      expect(failedRedirect.status).toBe('available')
      expect(failedRedirect.error).toMatch(/untrusted download host/)

      // Valid download succeeds.
      badRedirect = false
      const downloaded = await service.download()
      expect(downloaded.status).toBe('downloaded')

      // Cancelling quit confirmation keeps app running and does not arm installer.
      confirmAnswer = false
      await service.install()
      expect(quitRequested).toBe(0)
      expect(service.launchPendingInstaller()).toBe(false)

      // Confirming quit requests app.quit() and launches installer when before-quit completes.
      confirmAnswer = true
      await service.install()
      expect(quitRequested).toBe(1)
      expect(service.launchPendingInstaller()).toBe(true)
      expect(launched).toEqual([downloaded.downloadedPath!])
      // One-shot launch: calling twice never spawns a duplicate installer.
      expect(service.launchPendingInstaller()).toBe(false)
      // Windows NSIS updates stay non-silent so the compact progress banner shows,
      // while --updated + --force-run skip wizard pages and auto-relaunch Pig.
      expect([...WINDOWS_NSIS_UPDATE_ARGS]).toEqual(['--updated', '--force-run'])
    })
  })

  test('ignores prereleases and keeps silent background failures quiet', async () => {
    await withTempDir(async (dir) => {
      let mode: 'prerelease' | 'network-error' = 'prerelease'
      const service = new AppUpdaterService({
        currentVersion: '0.0.5',
        platform: 'darwin',
        arch: 'arm64',
        updatesDir: () => join(dir, 'updates'),
        fetchImpl: async () => {
          if (mode === 'network-error') throw new Error('offline')
          return new Response(JSON.stringify(makeGitHubRelease('0.0.6', { prerelease: true })), {
            status: 200,
            headers: { 'content-type': 'application/json' }
          })
        },
        loadPreferences: async () => ({ autoCheck: true, skippedVersion: null }),
        savePreferences: async (patch) => ({ autoCheck: patch.autoCheck ?? true, skippedVersion: patch.skippedVersion ?? null })
      })

      const pre = await service.check(true)
      expect(pre.status).toBe('up-to-date')
      expect(pre.release).toBeNull()

      mode = 'network-error'
      const bgFail = await service.check(false)
      expect(bgFail.status).toBe('up-to-date')
      expect(bgFail.error).toBeNull()

      const manualFail = await service.check(true)
      expect(manualFail.status).toBe('error')
      expect(manualFail.error).toBe('offline')
    })
  })

  test('post-update cleanup detaches installed macOS DMG, skips self-mounted volume, and preserves newer downloads', async () => {
    const sampleHdiutil = [
      'framework       : 710.60.3',
      '================================================',
      'image-path      : /tmp/updates/0.0.5/Pig-0.0.5-arm64.dmg',
      '/dev/disk4\tGUID_partition_scheme\t',
      '/dev/disk4s1\t48465300-0000-11AA-AA11-00306543ECAC\t/Volumes/Pig 0.0.5-arm64',
      '================================================',
      'image-path      : /Users/alice/Downloads/OtherApp.dmg',
      '/dev/disk5s1\tApple_HFS\t/Volumes/OtherApp'
    ].join('\n')
    expect(parseHdiutilInfo(sampleHdiutil)).toEqual([
      { imagePath: '/tmp/updates/0.0.5/Pig-0.0.5-arm64.dmg', mountPoints: ['/Volumes/Pig 0.0.5-arm64'] },
      { imagePath: '/Users/alice/Downloads/OtherApp.dmg', mountPoints: ['/Volumes/OtherApp'] }
    ])

    await withTempDir(async (dir) => {
      const updatesRoot = join(dir, 'updates')
      const dir004 = join(updatesRoot, '0.0.4')
      const dir005 = join(updatesRoot, '0.0.5')
      const dir006 = join(updatesRoot, '0.0.6')
      mkdirSync(dir004, { recursive: true })
      mkdirSync(dir005, { recursive: true })
      mkdirSync(dir006, { recursive: true })
      const dmg005 = join(dir005, 'Pig-0.0.5-arm64.dmg')
      writeFileSync(join(dir004, 'Pig-0.0.4-arm64.dmg'), 'old')
      writeFileSync(dmg005, 'current')
      writeFileSync(join(dir006, 'Pig-0.0.6-arm64.dmg'), 'newer')

      // Running directly from inside the mounted DMG must neither detach nor delete it.
      const detachedWhileInside: string[] = []
      const insideService = new AppUpdaterService({
        currentVersion: '0.0.5',
        platform: 'darwin',
        arch: 'arm64',
        execPath: '/Volumes/Pig 0.0.5-arm64/Pig.app/Contents/MacOS/Pig',
        updatesDir: () => updatesRoot,
        listMountedImages: async () => [
          { imagePath: dmg005, mountPoints: ['/Volumes/Pig 0.0.5-arm64'] },
          { imagePath: '/Users/alice/Other.dmg', mountPoints: ['/Volumes/Other'] }
        ],
        detachMountPoint: async (mp) => { detachedWhileInside.push(mp); return true }
      })
      const insideResult = await insideService.cleanupInstalledUpdates()
      expect(detachedWhileInside).toEqual([])
      expect(insideResult.removedVersions).toEqual(['0.0.4'])
      expect(existsSync(dir004)).toBe(false)
      expect(existsSync(dir005)).toBe(true)
      expect(existsSync(dir006)).toBe(true)

      // Once running from /Applications/Pig.app, detaches the Pig 0.0.5 DMG and prunes 0.0.5 while keeping 0.0.6 and unrelated DMGs.
      const detachedFromApps: string[] = []
      const appsService = new AppUpdaterService({
        currentVersion: '0.0.5',
        platform: 'darwin',
        arch: 'arm64',
        execPath: '/Applications/Pig.app/Contents/MacOS/Pig',
        updatesDir: () => updatesRoot,
        listMountedImages: async () => [
          { imagePath: dmg005, mountPoints: ['/Volumes/Pig 0.0.5-arm64'] },
          { imagePath: '/Users/alice/Other.dmg', mountPoints: ['/Volumes/Other'] }
        ],
        detachMountPoint: async (mp) => { detachedFromApps.push(mp); return true }
      })
      const appsResult = await appsService.cleanupInstalledUpdates()
      expect(detachedFromApps).toEqual(['/Volumes/Pig 0.0.5-arm64'])
      expect(appsResult.detached).toEqual(['/Volumes/Pig 0.0.5-arm64'])
      expect(appsResult.removedVersions).toEqual(['0.0.5'])
      expect(existsSync(dir005)).toBe(false)
      expect(existsSync(dir006)).toBe(true)
    })
  })
})
