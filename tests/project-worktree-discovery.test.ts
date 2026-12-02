import { mock, test } from 'bun:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { runSelf } from './helpers/subprocess.ts'

const modulePath = (path: string) => fileURLToPath(new URL(path, import.meta.url))

async function runFixture(): Promise<void> {
  let sessionScans = 0
  let inFlightDiscover = 0
  let maxConcurrentDiscover = 0
  let totalDiscoverCalls = 0
  const watched = new Map<string, string[]>()
  let opened = ['/project', '/broken', '/plain', '/unknown', '/closing']

  mock.module('electron', () => ({
    BrowserWindow: { getAllWindows: () => [] }
  }))
  mock.module(modulePath('../src/main/opened-projects.ts'), () => ({
    listOpenedCwds: async () => opened
  }))
  mock.module(modulePath('../src/main/pig-dir.ts'), () => ({
    pigPath: (name: string) => `/pig/${name}`
  }))
  mock.module(modulePath('../src/main/pi/session-loader.ts'), () => ({
    listProject: async () => { sessionScans++; return null }
  }))
  mock.module(modulePath('../src/main/git/head-watch.ts'), () => ({
    createHeadWatchManager: () => ({
      sync: async (projectCwd: string, cwds: string[]) => { watched.set(projectCwd, cwds) },
      retain: () => {},
      forget: () => {}
    })
  }))
  mock.module(modulePath('../src/main/worktrees.ts'), () => ({
    git: async () => '',
    isGitProject: async (cwd: string) => {
      if (cwd === '/unknown') throw new Error('git probe failed')
      return cwd !== '/plain'
    },
    WorktreeService: class {
      async discover(cwd: string) {
        totalDiscoverCalls++
        inFlightDiscover++
        maxConcurrentDiscover = Math.max(maxConcurrentDiscover, inFlightDiscover)
        try {
          await Bun.sleep(5)
          if (cwd === '/broken') throw new Error('git failed')
          // Unpinned while its listing was still running.
          if (cwd === '/closing') opened = opened.filter((item) => item !== cwd)
          return [{
            cwd,
            branch: 'main',
            isPrimary: true,
            locked: false,
            missing: false,
            managed: false
          }]
        } finally {
          inFlightDiscover--
        }
      }
    }
  }))

  const { applyLocaleSetting } = await import('../src/main/i18n')
  // Pig's own errors come from the dictionary: pin the wording these tests spell out.
  applyLocaleSetting('zh-CN')
  const { discoverOpenedWorktrees, loadWorktreeSessions } = await import('../src/main/project-worktrees')
  assert.deepEqual(await discoverOpenedWorktrees(), [
    {
      cwd: '/project',
      hasGit: true,
      worktrees: [{
        cwd: '/project',
        branch: 'main',
        isPrimary: true,
        locked: false,
        missing: false,
        managed: false
      }]
    },
    { cwd: '/broken', hasGit: true, worktrees: null, gitError: 'git failed' },
    {
      cwd: '/plain',
      hasGit: false,
      worktrees: [{
        cwd: '/plain',
        branch: 'main',
        isPrimary: true,
        locked: false,
        missing: false,
        managed: false
      }]
    },
    { cwd: '/unknown', hasGit: null, worktrees: null, gitError: 'git probe failed' },
    {
      cwd: '/closing',
      hasGit: true,
      worktrees: [{
        cwd: '/closing',
        branch: 'main',
        isPrimary: true,
        locked: false,
        missing: false,
        managed: false
      }]
    }
  ])
  await Bun.sleep(0)
  assert.equal(sessionScans, 0, 'worktree discovery must not enter the session loader')
  // A plain folder's stand-in row and a failed listing have no HEAD to follow; a project closed
  // during its own listing is not watched again.
  assert.deepEqual(Object.fromEntries(watched), { '/project': ['/project'], '/broken': [], '/plain': [], '/unknown': [] })
  assert.deepEqual(await loadWorktreeSessions('/project', '/project'), [])
  assert.equal(sessionScans, 1, 'entering a discovered worktree scans only its own session directory')
  await assert.rejects(loadWorktreeSessions('/project', '/other'), /不属于已打开项目/)
  assert.equal(sessionScans, 1)

  // Concurrency cap and singleflight coalescing across many opened projects.
  opened = Array.from({ length: 8 }, (_, index) => `/repo-${index}`)
  maxConcurrentDiscover = 0
  totalDiscoverCalls = 0
  const [firstBurst, secondBurst] = await Promise.all([
    discoverOpenedWorktrees(),
    discoverOpenedWorktrees()
  ])
  assert.equal(firstBurst, secondBurst, 'concurrent discoverOpenedWorktrees calls share one in-flight sweep')
  assert.equal(totalDiscoverCalls, 8, 'coalesced sweep runs discover once per project')
  assert.ok(maxConcurrentDiscover <= 4, `expected concurrency <= 4, got ${maxConcurrentDiscover}`)
  assert.deepEqual(firstBurst.map((item) => item.cwd), opened, 'results preserve opened project order')
}

if (process.argv[2] === '--project-worktree-discovery-fixture') {
  await runFixture()
} else {
  test('project discovery: focus refresh does not scan session files', async () => {
    const { exitCode: code, stdout, stderr } = await runSelf(import.meta.path, ['--project-worktree-discovery-fixture'], { timeoutMs: 5_000 })
    assert.equal(code, 0, stderr || stdout)
  }, 10_000)
}
