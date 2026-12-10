import { expect, test } from 'bun:test'
import { SHELL_COMMAND_ENV_VAR } from '@earendil-works/pi-coding-agent'
import { sandboxEnvironment } from '../src/main/sandbox/environment'
import { guardedShellOperations } from '../src/main/sandbox/shell'

test('only toolchain environment reaches sandboxed commands, never arbitrary credentials or startup loaders', () => {
  const env = sandboxEnvironment({
    PATH: '/bin', HOME: '/home/test', LANG: 'en_US.UTF-8', LC_ALL: 'C', CARGO_HOME: '/cache/cargo',
    NODE_OPTIONS: '--import loader', BASH_ENV: 'loader', PIG_DIR: '/private/config',
    PI_CODING_AGENT_DIR: '/private/config/agent',
    DATABASE_URL: 'scheme://sentinel:sentinel@db.example', API_KEY: 'sentinel', ODD_PRIVATE_VALUE: 'sentinel',
    PI_SESSION_ID: 'private-session', ELECTRON_RUN_AS_NODE: '1'
  })
  expect(env).toEqual({ PATH: '/bin', HOME: '/home/test', LANG: 'en_US.UTF-8', LC_ALL: 'C', CARGO_HOME: '/cache/cargo' })
  expect(JSON.stringify(env)).not.toContain('sentinel')
})

test('guardedShellOperations passes commandTransport="env" via SHELL_COMMAND_ENV_VAR instead of argv', async () => {
  let disposed = false
  const chunks: Buffer[] = []
  const operations = guardedShellOperations(
    undefined,
    { check() {}, dispose() { disposed = true } },
    () => ({ shell: '/bin/sh', args: ['-c', `eval "$${SHELL_COMMAND_ENV_VAR}"`], commandTransport: 'env' })
  )
  const result = await operations.exec('printf "%s:%s" "$#" "env-ok"', process.cwd(), {
    onData: (data) => chunks.push(data)
  })
  expect(result.exitCode).toBe(0)
  expect(disposed).toBe(true)
  expect(Buffer.concat(chunks).toString('utf8')).toBe('0:env-ok')
})

test('guardedShellOperations strips PIG_DIR and PI_CODING_AGENT_DIR from inherited unsandboxed env', async () => {
  const prevPig = process.env.PIG_DIR
  const prevAgent = process.env.PI_CODING_AGENT_DIR
  process.env.PIG_DIR = '/tmp/pig-internal'
  process.env.PI_CODING_AGENT_DIR = '/tmp/pig-internal/agent'
  try {
    const chunks: Buffer[] = []
    const operations = guardedShellOperations(
      undefined,
      { check() {}, dispose() {} },
      () => ({ shell: '/bin/sh', args: ['-c'] })
    )
    const result = await operations.exec('printf "%s|%s" "${PIG_DIR:-}" "${PI_CODING_AGENT_DIR:-}"', process.cwd(), {
      onData: (data) => chunks.push(data)
    })
    expect(result.exitCode).toBe(0)
    expect(Buffer.concat(chunks).toString('utf8')).toBe('|')
  } finally {
    if (prevPig === undefined) delete process.env.PIG_DIR
    else process.env.PIG_DIR = prevPig
    if (prevAgent === undefined) delete process.env.PI_CODING_AGENT_DIR
    else process.env.PI_CODING_AGENT_DIR = prevAgent
  }
})
