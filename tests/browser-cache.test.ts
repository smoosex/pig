/** Browser cache accounting, single-flight clearing, and General Settings card behavior. */
import { describe, expect, test } from 'bun:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  BrowserCacheController,
  measureDirectoryBytes,
  type CacheClearableSession
} from '../src/main/features/browser/cache'
import { runSelf } from './helpers/subprocess.ts'

async function uiFixture(): Promise<void> {
  const { GlobalRegistrator } = await import('@happy-dom/global-registrator')
  GlobalRegistrator.register({ url: 'http://localhost' })
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  let currentBytes = 2 * 1024 * 1024
  let failClear = false
  let statsCalls = 0
  let clearCalls = 0
  Object.assign(window, {
    api: {
      supportsGlass: false,
      browser: {
        getCacheStats: async () => {
          statsCalls++
          return { bytes: currentBytes }
        },
        clearCache: async () => {
          clearCalls++
          if (failClear) throw new Error('Cache busy')
          const beforeBytes = currentBytes
          currentBytes = 1024
          return { beforeBytes, afterBytes: currentBytes, freedBytes: beforeBytes - currentBytes }
        }
      }
    }
  })
  const { act, createElement: h } = await import('react')
  const { createRoot } = await import('react-dom/client')
  const { useSettingsStore } = await import('../src/renderer/src/stores/settings')
  useSettingsStore.setState({ locale: 'zh-CN', localeSetting: 'zh-CN' })
  const { TooltipProvider } = await import('../src/renderer/src/components/ui/tooltip')
  const { BrowserCacheCard } = await import('../src/renderer/src/components/settings/BrowserCacheCard')

  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  const flush = () => act(async () => { await Bun.sleep(0) })
  try {
    await act(async () => { root.render(h(TooltipProvider, null, h(BrowserCacheCard))) })
    await flush()
    assert.equal(statsCalls, 1)
    assert.ok(host.textContent?.includes('2.0 MB'), 'renders initial formatted cache size')
    assert.ok(host.textContent?.includes('保留网站登录态'), 'explains sign-ins remain intact')

    const clearBtn = [...host.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.includes('清理缓存'))!
    assert.ok(clearBtn, 'renders one-click clear button')
    await act(async () => { clearBtn.click() })
    await flush()
    assert.equal(clearCalls, 1)
    assert.ok(host.textContent?.includes('1 KB'), 'updates displayed size to post-clear remainder')
    assert.equal(host.querySelector('[role="alert"]'), null)

    failClear = true
    await act(async () => { clearBtn.click() })
    await flush()
    assert.equal(host.querySelector('[role="alert"]')?.textContent, 'Cache busy', 'surfaces clear errors honestly')
  } finally {
    await act(async () => { root.unmount() })
    host.remove()
    await GlobalRegistrator.unregister()
  }
}

if (process.argv.includes('--browser-cache-ui-fixture')) {
  await uiFixture()
} else {
  describe('BrowserCacheController', () => {
    test('measures only web/script cache trees, ignores sign-in data & symlinks, and clears single-flight', async () => {
      const root = await mkdtemp(join(tmpdir(), 'pig-browser-cache-'))
      const partition = join(root, 'Partitions', 'pig-browser')
      try {
        await mkdir(join(partition, 'Cache', 'Cache_Data'), { recursive: true })
        await mkdir(join(partition, 'Code Cache', 'js'), { recursive: true })
        await mkdir(join(partition, 'Service Worker', 'CacheStorage'), { recursive: true })
        await mkdir(join(root, 'Cache'), { recursive: true })
        await writeFile(join(partition, 'Cache', 'Cache_Data', 'entry1'), Buffer.alloc(1000))
        await writeFile(join(partition, 'Code Cache', 'js', 'chunk1'), Buffer.alloc(400))
        await writeFile(join(partition, 'Service Worker', 'CacheStorage', 'sw1'), Buffer.alloc(200))
        await writeFile(join(root, 'Cache', 'app1'), Buffer.alloc(100))
        // Cookies and local data must never be counted or deleted.
        await writeFile(join(partition, 'Cookies'), Buffer.alloc(5000))
        const outside = join(root, 'outside-big')
        await writeFile(outside, Buffer.alloc(9000))
        await symlink(outside, join(partition, 'Cache', 'linked-big'))

        const calls: string[] = []
        let releaseGate!: () => void
        const gate = new Promise<void>((resolve) => { releaseGate = resolve })
        const browserSession: CacheClearableSession = {
          clearCache: async () => {
            calls.push('browser:cache')
            await gate
            await rm(join(partition, 'Cache', 'Cache_Data', 'entry1'))
          },
          clearCodeCaches: async () => {
            calls.push('browser:code')
            await rm(join(partition, 'Code Cache', 'js', 'chunk1'))
          },
          clearStorageData: async (options) => {
            calls.push(`browser:storage:${(options?.storages ?? []).join(',')}`)
            await rm(join(partition, 'Service Worker', 'CacheStorage', 'sw1'))
          }
        }
        const defaultSession: CacheClearableSession = {
          clearCache: async () => {
            calls.push('default:cache')
            await rm(join(root, 'Cache', 'app1'))
          },
          clearCodeCaches: async () => { calls.push('default:code') }
        }

        const controller = new BrowserCacheController(() => root, () => browserSession, () => defaultSession)
        expect(await controller.getStats()).toEqual({ bytes: 1700 })

        // Concurrent clear calls share one single-flight operation.
        const first = controller.clear()
        const second = controller.clear()
        releaseGate()
        const [r1, r2] = await Promise.all([first, second])
        expect(r1).toEqual({ beforeBytes: 1700, afterBytes: 0, freedBytes: 1700 })
        expect(r2).toEqual(r1)
        expect(calls).toEqual([
          'browser:cache',
          'browser:code',
          'browser:storage:cachestorage',
          'default:cache',
          'default:code'
        ])
      } finally {
        await rm(root, { recursive: true, force: true })
      }
    })

    test('surfaces clear failures honestly instead of pretending cache cleared', async () => {
      const root = await mkdtemp(join(tmpdir(), 'pig-browser-cache-fail-'))
      try {
        const broken: CacheClearableSession = {
          clearCache: async () => { throw new Error('disk locked') },
          clearCodeCaches: async () => {}
        }
        const controller = new BrowserCacheController(() => root, () => broken)
        await expect(controller.clear()).rejects.toThrow('disk locked')
      } finally {
        await rm(root, { recursive: true, force: true })
      }
    })

    test('prefers session.storagePath over fallback userData layout without double-counting', async () => {
      const root = await mkdtemp(join(tmpdir(), 'pig-browser-cache-storage-path-'))
      const customBrowser = join(root, 'custom-browser')
      const customDefault = join(root, 'custom-default')
      try {
        await mkdir(join(customBrowser, 'Cache'), { recursive: true })
        await mkdir(join(customDefault, 'Code Cache'), { recursive: true })
        await mkdir(join(root, 'Cache'), { recursive: true })
        await writeFile(join(customBrowser, 'Cache', 'a'), Buffer.alloc(320))
        await writeFile(join(customDefault, 'Code Cache', 'b'), Buffer.alloc(180))
        await writeFile(join(root, 'Cache', 'unused-fallback'), Buffer.alloc(999))

        const browserSession: CacheClearableSession = {
          storagePath: customBrowser,
          clearCache: async () => {},
          clearCodeCaches: async () => {}
        }
        const defaultSession: CacheClearableSession = {
          storagePath: customDefault,
          clearCache: async () => {},
          clearCodeCaches: async () => {}
        }
        const controller = new BrowserCacheController(() => root, () => browserSession, () => defaultSession)
        expect(await controller.getStats()).toEqual({ bytes: 500 })

        // Same storagePath on both sessions is deduplicated.
        const sharedController = new BrowserCacheController(() => root, () => browserSession, () => ({
          ...defaultSession,
          storagePath: customBrowser
        }))
        expect(await sharedController.getStats()).toEqual({ bytes: 320 })
      } finally {
        await rm(root, { recursive: true, force: true })
      }
    })

    test('skips Windows delete-pending EPERM and EBUSY entries while preserving POSIX EPERM errors', async () => {
      const fakeDirent = (name: string) => ({
        name,
        isSymbolicLink: () => false,
        isDirectory: () => false
      })
      const makeErr = (code: string) => Object.assign(new Error(code), { code })
      const fs = {
        readdir: (async () => [fakeDirent('good'), fakeDirent('pending'), fakeDirent('busy')]) as unknown as typeof import('node:fs/promises').readdir,
        lstat: (async (target: string) => {
          if (target.endsWith('pending')) throw makeErr('EPERM')
          if (target.endsWith('busy')) throw makeErr('EBUSY')
          return { isFile: () => true, size: 256 }
        }) as unknown as typeof import('node:fs/promises').lstat
      }

      expect(await measureDirectoryBytes('/fake/cache', { platform: 'win32', fs })).toBe(256)
      await expect(measureDirectoryBytes('/fake/cache', { platform: 'darwin', fs })).rejects.toThrow('EPERM')
    })
  })

  test('BrowserCacheCard displays size, clears in one click, and reports errors', async () => {
    const result = await runSelf(import.meta.path, ['--browser-cache-ui-fixture'], { timeoutMs: 12_000 })
    assert.equal(result.exitCode, 0, result.stderr || result.stdout)
  })
}
