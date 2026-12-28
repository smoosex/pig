/**
 * Protocol and integration tests for OpenAI Codex (`codex app-server --stdio`) and
 * Anthropic Claude Code (`claude -p --input-format stream-json --output-format stream-json`)
 * external agent providers, plus read-only Claude JSONL session history parsing.
 */
import { describe, expect, test } from 'bun:test'
import { chmodSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  EXTERNAL_AGENT_PROVIDERS,
  EXTERNAL_AGENT_SKIP_PERMISSIONS_MODE,
  type ExternalAgentEvent
} from '../src/shared/external-agents'
import { sanitizedExternalEnv } from '../src/main/external-agents/binary'
import { listExternalAgentProviders } from '../src/main/external-agents/registry'
import { codexProvider } from '../src/main/external-agents/providers/codex'
import { claudeProvider } from '../src/main/external-agents/providers/claude'
import {
  claudeProjectSlug,
  hasClaudeSessionFileSync,
  listClaudeSessions,
  parseClaudeSessionJsonl,
  readClaudeSessionHistory
} from '../src/main/external-agents/providers/claude/history'
import {
  CodexDaemonPool,
  createCodexGuiSession,
  probeCodexConfigOptions
} from '../src/main/external-agents/transports/codex-session'
import {
  createClaudeGuiSession,
  fetchClaudeAccountQuota,
  probeClaudeConfigOptions
} from '../src/main/external-agents/transports/claude-session'

function writeExecutable(dir: string, name: string, source: string): string {
  const file = join(dir, name)
  writeFileSync(file, `#!/usr/bin/env node\n${source}`, 'utf8')
  chmodSync(file, 0o755)
  return file
}

const FAKE_CODEX_SCRIPT = `
const readline = require('node:readline');
const rl = readline.createInterface({ input: process.stdin });
const send = (obj) => process.stdout.write(JSON.stringify(obj) + '\\n');
let threadCounter = 0;
let lastStartParams = null;
let lastTurnParams = null;
let lastForkParams = null;
let pendingApproval = null;

rl.on('line', (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (!msg.method) {
    if (pendingApproval && msg.id === pendingApproval.id) {
      const done = pendingApproval.resolve;
      pendingApproval = null;
      done(msg.result);
    }
    return;
  }
  const { id, method, params } = msg;
  if (method === 'initialize') {
    send({ jsonrpc: '2.0', id, result: { userAgent: 'codex-fake/1.0' } });
    return;
  }
  if (method === 'initialized') return;
  if (method === 'model/list') {
    send({
      jsonrpc: '2.0',
      id,
      result: {
        data: [
          {
            id: 'gpt-6.3-astra',
            model: 'gpt-6.3-astra',
            displayName: 'GPT-6.3-Astra',
            description: 'Flagship model',
            hidden: false,
            isDefault: true,
            defaultReasoningEffort: 'medium',
            supportedReasoningEfforts: [
              { reasoningEffort: 'low', description: 'Fast' },
              { reasoningEffort: 'medium', description: 'Balanced' },
              { reasoningEffort: 'high', description: 'Deep' }
            ]
          },
          {
            id: 'gpt-6.3-mini',
            model: 'gpt-6.3-mini',
            displayName: 'GPT-6.3-Mini',
            description: 'Fast model',
            hidden: false,
            isDefault: false,
            defaultReasoningEffort: 'low',
            supportedReasoningEfforts: [{ reasoningEffort: 'low', description: 'Fast' }]
          }
        ]
      }
    });
    return;
  }
  if (method === 'skills/list') {
    send({
      jsonrpc: '2.0',
      id,
      result: {
        data: [{
          cwd: params?.cwds?.[0] || '',
          skills: [{ name: 'codex-review', description: 'Run codex review', enabled: true }]
        }]
      }
    });
    return;
  }
  if (method === 'account/rateLimits/read') {
    send({
      jsonrpc: '2.0',
      id,
      result: {
        rateLimitsByLimitId: {
          codex: {
            limitId: 'codex',
            planType: 'plus',
            primary: { usedPercent: 25, windowDurationMins: 300, resetsAt: 1798458988 },
            secondary: { usedPercent: 10, windowDurationMins: 10080, resetsAt: 1799025360 }
          }
        }
      }
    });
    return;
  }
  if (method === 'thread/list') {
    send({
      jsonrpc: '2.0',
      id,
      result: {
        data: [{
          id: 'thr-existing-1',
          cwd: params?.cwd || '/repo',
          name: 'Refactor parser',
          preview: 'Refactor parser',
          updatedAt: 1797395082,
          createdAt: 1797245719
        }]
      }
    });
    return;
  }
  if (method === 'thread/resume') {
    if (params?.threadId === 'thr-empty-no-rollout') {
      send({ jsonrpc: '2.0', id, error: { code: -32600, message: 'no rollout found for thread id thr-empty-no-rollout' } });
      return;
    }
    send({
      jsonrpc: '2.0',
      id,
      result: {
        thread: { id: params.threadId, cwd: params.cwd, name: 'Resumed', preview: '', updatedAt: 1797395100, turns: [] },
        model: 'gpt-6.3-astra',
        reasoningEffort: 'medium'
      }
    });
    return;
  }
  if (method === 'thread/start') {
    threadCounter += 1;
    lastStartParams = params;
    const tid = 'thr-new-' + threadCounter;
    send({
      jsonrpc: '2.0',
      id,
      result: {
        thread: { id: tid, cwd: params.cwd, name: '', preview: '', updatedAt: 1797395100, turns: [] },
        model: 'gpt-6.3-astra',
        reasoningEffort: 'medium'
      }
    });
    return;
  }
  if (method === 'thread/fork') {
    lastForkParams = params;
    send({
      jsonrpc: '2.0',
      id,
      result: {
        thread: { id: 'thr-fork-1', cwd: params.cwd, name: 'Forked', preview: '', updatedAt: 1797395200, turns: [] },
        model: 'gpt-6.3-astra',
        reasoningEffort: 'medium'
      }
    });
    return;
  }
  if (method === 'thread/unsubscribe') {
    send({ jsonrpc: '2.0', id, result: {} });
    return;
  }
  if (method === 'turn/interrupt') {
    send({ jsonrpc: '2.0', id, result: {} });
    send({
      jsonrpc: '2.0',
      method: 'turn/completed',
      params: { threadId: params.threadId, turn: { id: params.turnId || 'turn-codex-1', status: 'interrupted', items: [] } }
    });
    return;
  }
  if (method === 'turn/start') {
    lastTurnParams = params;
    const threadId = params.threadId;
    const turnId = 'turn-codex-1';
    const text = (params.input || []).find((i) => i.type === 'text')?.text || '';
    send({ jsonrpc: '2.0', id, result: { turn: { id: turnId, status: 'inProgress', items: [] } } });
    send({ jsonrpc: '2.0', method: 'turn/started', params: { threadId, turn: { id: turnId, status: 'inProgress', items: [] } } });

    if (text.includes('WAIT_CANCEL')) return;

    const finishTurn = (approvalDecision) => {
      send({ jsonrpc: '2.0', method: 'item/reasoning/summaryTextDelta', params: { threadId, turnId, itemId: 'r-1', delta: 'Thinking...', summaryIndex: 0 } });
      send({
        jsonrpc: '2.0',
        method: 'item/started',
        params: { threadId, turnId, startedAtMs: Date.now(), item: { type: 'commandExecution', id: 'cmd-1', command: 'echo hi', cwd: '/repo', status: 'inProgress', aggregatedOutput: '' } }
      });
      send({ jsonrpc: '2.0', method: 'item/commandExecution/outputDelta', params: { threadId, turnId, itemId: 'cmd-1', delta: 'hi\\n' } });
      send({
        jsonrpc: '2.0',
        method: 'item/completed',
        params: { threadId, turnId, completedAtMs: Date.now(), item: { type: 'commandExecution', id: 'cmd-1', command: 'echo hi', cwd: '/repo', status: 'completed', aggregatedOutput: 'hi\\n' } }
      });
      send({
        jsonrpc: '2.0',
        method: 'turn/plan/updated',
        params: { threadId, turnId, explanation: null, plan: [{ step: 'Verify output', status: 'completed' }] }
      });
      const meta = JSON.stringify({
        model: lastTurnParams.model,
        effort: lastTurnParams.effort,
        approvalPolicy: lastTurnParams.approvalPolicy || null,
        sandboxType: lastTurnParams.sandboxPolicy?.type || null,
        startReviewer: lastStartParams?.approvalsReviewer || null,
        turnReviewer: lastTurnParams.approvalsReviewer || null,
        hasDevInstructions: Boolean(lastStartParams?.developerInstructions),
        toolToken: process.env.PIG_TOOL_TOKEN || '',
        decision: approvalDecision || null,
        forkLastTurnId: lastForkParams?.lastTurnId || null
      });
      send({ jsonrpc: '2.0', method: 'item/agentMessage/delta', params: { threadId, turnId, itemId: 'm-1', delta: 'Codex reply: ' + meta } });
      send({
        jsonrpc: '2.0',
        method: 'thread/tokenUsage/updated',
        params: {
          threadId,
          turnId,
          tokenUsage: {
            modelContextWindow: 200000,
            last: { totalTokens: 1500, inputTokens: 1000, cachedInputTokens: 200, cacheWriteInputTokens: 0, outputTokens: 300, reasoningOutputTokens: 50 },
            total: { totalTokens: 1500, inputTokens: 1000, cachedInputTokens: 200, cacheWriteInputTokens: 0, outputTokens: 300, reasoningOutputTokens: 50 }
          }
        }
      });
      send({
        jsonrpc: '2.0',
        method: 'turn/completed',
        params: { threadId, turn: { id: turnId, status: 'completed', items: [] } }
      });
    };

    if (text.includes('NEED_APPROVAL')) {
      pendingApproval = { id: 901, resolve: (res) => finishTurn(res?.decision) };
      send({
        jsonrpc: '2.0',
        id: 901,
        method: 'item/commandExecution/requestApproval',
        params: { kind: 'command', threadId, turnId, itemId: 'cmd-1', startedAtMs: Date.now(), environmentId: null, command: 'rm -rf tmp', cwd: '/repo', reason: 'Clean temp dir' }
      });
    } else {
      finishTurn(null);
    }
  }
});
`

const FAKE_CLAUDE_SCRIPT = `
const readline = require('node:readline');
const rl = readline.createInterface({ input: process.stdin });
const send = (obj) => process.stdout.write(JSON.stringify(obj) + '\\n');
const argv = process.argv.slice(2);
let currentModel = 'default';
let currentEffort = 'medium';
let currentMode = 'default';
let pendingPerm = null;

rl.on('line', (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);

  if (msg.type === 'control_request') {
    const rid = msg.request_id;
    const req = msg.request || {};
    if (req.subtype === 'initialize') {
      send({
        type: 'control_response',
        response: {
          subtype: 'success',
          request_id: rid,
          response: {
            models: [
              { value: 'default', displayName: 'Default', description: 'Recommended', supportedEffortLevels: ['low', 'medium', 'high', 'max'] },
              { value: 'claude-sonnet-4-6', displayName: 'Sonnet 4.6', description: 'Fast', supportedEffortLevels: ['low', 'medium', 'high'] }
            ],
            commands: [
              { name: 'compact', description: 'Compact conversation', argumentHint: '' },
              { name: 'custom-skill', description: 'Project skill', argumentHint: '<target>' }
            ],
            current_permission_mode: currentMode
          }
        }
      });
      return;
    }
    if (req.subtype === 'get_context_usage') {
      send({
        type: 'control_response',
        response: { subtype: 'success', request_id: rid, response: { totalTokens: 4200, maxTokens: 200000 } }
      });
      return;
    }
    if (req.subtype === 'get_usage') {
      send({
        type: 'control_response',
        response: {
          subtype: 'success',
          request_id: rid,
          response: {
            subscription_type: 'max',
            rate_limits: {
              five_hour: { name: '5-hour window', window: '5h', utilization: 0.4, resets_at: 1798458988 }
            }
          }
        }
      });
      return;
    }
    if (req.subtype === 'set_model') {
      currentModel = req.model;
      send({ type: 'control_response', response: { subtype: 'success', request_id: rid, response: { model: currentModel } } });
      return;
    }
    if (req.subtype === 'apply_flag_settings') {
      if (req.settings?.effortLevel) currentEffort = req.settings.effortLevel;
      send({ type: 'control_response', response: { subtype: 'success', request_id: rid, response: {} } });
      return;
    }
    if (req.subtype === 'set_permission_mode') {
      currentMode = req.mode;
      send({ type: 'control_response', response: { subtype: 'success', request_id: rid, response: { mode: currentMode } } });
      return;
    }
    if (req.subtype === 'interrupt') {
      send({ type: 'control_response', response: { subtype: 'success', request_id: rid, response: {} } });
      send({ type: 'result', subtype: 'interrupted', is_error: false });
      return;
    }
  }

  if (msg.type === 'control_response') {
    const resp = msg.response;
    if (pendingPerm && resp?.request_id === pendingPerm.id) {
      const done = pendingPerm.resolve;
      pendingPerm = null;
      done(resp.response);
    }
    return;
  }

  if (msg.type === 'user') {
    const rawContent = msg.message?.content;
    const text = typeof rawContent === 'string'
      ? rawContent
      : Array.isArray(rawContent) ? rawContent.filter((b) => b.type === 'text').map((b) => b.text).join('\\n') : '';
    if (text.includes('WAIT_CANCEL')) return;

    const finish = (permBehavior) => {
      send({ type: 'stream_event', event: { type: 'message_start', message: { id: 'msg-1' } } });
      send({ type: 'stream_event', event: { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } } });
      send({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'Planning...' } } });
      send({ type: 'stream_event', event: { type: 'content_block_stop', index: 0 } });

      send({ type: 'stream_event', event: { type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 'tu-1', name: 'Bash', input: {} } } });
      send({ type: 'stream_event', event: { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '{"command":"ls -la"}' } } });
      send({ type: 'stream_event', event: { type: 'content_block_stop', index: 1 } });
      send({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu-1', content: 'README.md', is_error: false }] } });

      const addDirs = [];
      for (let i = 0; i < argv.length; i++) {
        if (argv[i] === '--add-dir' && argv[i + 1]) addDirs.push(argv[i + 1]);
      }
      const meta = JSON.stringify({
        model: currentModel,
        effort: currentEffort,
        mode: currentMode,
        hasDefaultPermissionFlag: argv.includes('--permission-mode') && argv[argv.indexOf('--permission-mode') + 1] === 'default',
        addDirs,
        hasAppendPrompt: argv.includes('--append-system-prompt'),
        toolToken: process.env.PIG_TOOL_TOKEN || '',
        hasForkFlag: argv.includes('--fork-session'),
        permBehavior: permBehavior || null
      });
      send({ type: 'stream_event', event: { type: 'content_block_start', index: 2, content_block: { type: 'text', text: '' } } });
      send({ type: 'stream_event', event: { type: 'content_block_delta', index: 2, delta: { type: 'text_delta', text: 'Claude reply: ' + meta } } });
      send({ type: 'stream_event', event: { type: 'content_block_stop', index: 2 } });
      send({
        type: 'result',
        subtype: 'success',
        is_error: false,
        usage: { input_tokens: 900, cache_read_input_tokens: 100, cache_creation_input_tokens: 50, output_tokens: 200 }
      });
    };

    if (text.includes('NEED_APPROVAL')) {
      pendingPerm = { id: 'perm-req-1', resolve: (res) => finish(res?.behavior) };
      send({
        type: 'control_request',
        request_id: 'perm-req-1',
        request: {
          subtype: 'can_use_tool',
          tool_name: 'Bash',
          tool_use_id: 'tu-1',
          input: { command: 'git status' },
          decision_reason: 'Run shell command',
          permission_suggestions: []
        }
      });
    } else {
      finish(null);
    }
  }
});
`

describe('External CLI agents: Codex and Claude Code', () => {
  test('registers agy, codex, and claude providers and strips CLAUDECODE from sanitized env', () => {
    expect([...EXTERNAL_AGENT_PROVIDERS]).toEqual(['agy', 'codex', 'claude'])
    const ids = listExternalAgentProviders().map((p) => p.id)
    expect(ids).toEqual(['agy', 'codex', 'claude'])

    const env = sanitizedExternalEnv({ PATH: '/usr/bin', CLAUDECODE: '1', PIG_DIR: '/tmp/pig', HOME: '/Users/test' })
    expect(env.CLAUDECODE).toBeUndefined()
    expect(env.PIG_DIR).toBeUndefined()
    expect(env.HOME).toBe('/Users/test')
  })

  test('builds accurate terminal and login specs for Codex and Claude Code', () => {
    const codexEmpty = codexProvider.terminalLaunchSpec({
      binaryPath: '/usr/local/bin/codex',
      cwd: '/repo',
      externalSessionId: 'thr-1',
      appVersion: '0.0.12',
      isEmptySession: true,
      skipPermissions: true,
      model: 'gpt-6.3-astra',
      thoughtLevel: 'high'
    })
    expect(codexEmpty.args).toEqual([
      '--dangerously-bypass-approvals-and-sandbox',
      '--model', 'gpt-6.3-astra',
      '-c', 'model_reasoning_effort="high"'
    ])

    const codexResumed = codexProvider.terminalLaunchSpec({
      binaryPath: '/usr/local/bin/codex',
      cwd: '/repo',
      externalSessionId: 'thr-1',
      appVersion: '0.0.12',
      isEmptySession: false
    })
    expect(codexResumed.args).toEqual(['resume', 'thr-1'])
    expect(codexProvider.loginLaunchSpec({ binaryPath: '/usr/local/bin/codex', cwd: '/repo', appVersion: '0.0.12' }).args).toEqual(['login'])

    const claudeEmpty = claudeProvider.terminalLaunchSpec({
      binaryPath: '/usr/local/bin/claude',
      cwd: '/nonexistent-cwd-for-test',
      externalSessionId: '11111111-1111-1111-1111-111111111111',
      appVersion: '0.0.12',
      isEmptySession: true,
      skipPermissions: true,
      model: 'claude-sonnet-4-6',
      thoughtLevel: 'high'
    })
    expect(claudeEmpty.args).toEqual([
      '--session-id', '11111111-1111-1111-1111-111111111111',
      '--dangerously-skip-permissions',
      '--model', 'claude-sonnet-4-6',
      '--effort', 'high'
    ])

    const claudeResumed = claudeProvider.terminalLaunchSpec({
      binaryPath: '/usr/local/bin/claude',
      cwd: '/repo',
      externalSessionId: '22222222-2222-2222-2222-222222222222',
      appVersion: '0.0.12',
      isEmptySession: false,
      model: 'default'
    })
    expect(claudeResumed.args).toEqual(['--resume', '22222222-2222-2222-2222-222222222222'])
    expect(claudeProvider.loginLaunchSpec({ binaryPath: '/usr/local/bin/claude', cwd: '/repo', appVersion: '0.0.12' }).args).toEqual(['auth', 'login'])
  })

  test('Codex app-server transport supports probe, quota, list, streaming, approvals, config switches, fork, and cancel', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pig-codex-test-'))
    const pool = new CodexDaemonPool()
    try {
      const bin = writeExecutable(dir, 'codex', FAKE_CODEX_SCRIPT)

      const probed = await probeCodexConfigOptions(bin, '0.0.12', pool)
      expect(probed.find((o) => o.category === 'model')?.options.map((c) => c.value)).toEqual(['gpt-6.3-astra', 'gpt-6.3-mini'])
      expect(probed.find((o) => o.category === 'thought_level')?.currentValue).toBe('medium')
      expect(probed.find((o) => o.category === 'mode')?.options.map((c) => c.value)).toEqual([
        'default',
        'auto_review',
        EXTERNAL_AGENT_SKIP_PERMISSIONS_MODE
      ])

      const daemon = pool.acquire(bin, '0.0.12')
      const listed = await daemon.listSessions(dir)
      expect(listed).toHaveLength(1)
      expect(listed[0]?.sessionId).toBe('thr-existing-1')

      const quota = await daemon.getAccountQuota()
      expect(quota.groups).toHaveLength(1)
      expect(quota.groups[0]?.buckets).toHaveLength(2)
      expect(quota.groups[0]?.buckets[0]?.remainingFraction).toBeCloseTo(0.75)

      const events: ExternalAgentEvent[] = []
      let revoked = false
      const handle = await createCodexGuiSession({
        tabId: 'ext:codex:test',
        binaryPath: bin,
        cwd: dir,
        appVersion: '0.0.12',
        pool,
        toolSlotFactory: async () => ({
          token: 'tok-codex',
          env: { binDir: dir, vars: { PIG_TOOL_TOKEN: 'tok-codex' } },
          browserSkillPath: '/tmp/browser/SKILL.md',
          terminalSkillPath: '/tmp/terminal/SKILL.md',
          setFlags: () => {},
          bind: () => {},
          revoke: () => { revoked = true }
        }),
        prepareToolSlot: () => ({
          systemPromptAppend: 'Use pig-ctl',
          allowedDirs: ['/tmp/browser', '/tmp/screenshots', '/tmp/terminal']
        }),
        callbacks: {
          onEvent: (ev) => {
            events.push(ev)
            if (ev.kind === 'permission-request') {
              handle.replyPermission(ev.request.requestId, 'accept')
            }
          },
          onExit: () => {}
        }
      })

      expect(handle.externalSessionId).toBe('thr-new-1')
      expect(handle.snapshot.commands.some((c) => c.name === 'codex-review')).toBe(true)

      const updatedOpts = await handle.setConfigOption('thought_level', 'high')
      expect(updatedOpts.find((o) => o.category === 'thought_level')?.currentValue).toBe('high')
      const skipOpts = await handle.setConfigOption('mode', EXTERNAL_AGENT_SKIP_PERMISSIONS_MODE)
      expect(skipOpts.find((o) => o.category === 'mode')?.currentValue).toBe(EXTERNAL_AGENT_SKIP_PERMISSIONS_MODE)
      const autoReviewOpts = await handle.setConfigOption('mode', 'auto_review')
      expect(autoReviewOpts.find((o) => o.category === 'mode')?.currentValue).toBe('auto_review')

      const res = await handle.prompt({ text: 'NEED_APPROVAL run it' })
      expect(res.stopReason).toBe('end_turn')
      expect(res.usage?.total).toBe(1500)

      const textOut = events.filter((e) => e.kind === 'text-chunk').map((e) => e.text).join('')
      const meta = JSON.parse(textOut.replace('Codex reply: ', ''))
      expect(meta).toMatchObject({
        model: 'gpt-6.3-astra',
        effort: 'high',
        approvalPolicy: 'on-request',
        sandboxType: 'workspaceWrite',
        startReviewer: 'user',
        turnReviewer: 'auto_review',
        hasDevInstructions: true,
        toolToken: 'tok-codex',
        decision: 'accept'
      })
      expect(events.some((e) => e.kind === 'thought-chunk')).toBe(true)
      expect(events.some((e) => e.kind === 'tool-call' && e.toolCall.status === 'completed')).toBe(true)
      expect(events.some((e) => e.kind === 'plan')).toBe(true)
      expect(events.some((e) => e.kind === 'usage' && e.usage.size === 200000)).toBe(true)

      // Empty Codex threads without a persisted rollout recover cleanly via thread/start instead of failing resume.
      const recovered = await createCodexGuiSession({
        tabId: 'ext:codex:recover-empty',
        binaryPath: bin,
        cwd: dir,
        externalSessionId: 'thr-empty-no-rollout',
        appVersion: '0.0.12',
        pool,
        callbacks: { onEvent: () => {}, onExit: () => {} }
      })
      expect(recovered.externalSessionId).not.toBe('thr-empty-no-rollout')
      await recovered.close()

      // Mid-turn fork passes lastTurnId
      const forked = await createCodexGuiSession({
        tabId: 'ext:codex:fork',
        binaryPath: bin,
        cwd: dir,
        appVersion: '0.0.12',
        pool,
        forkFrom: { sessionId: handle.externalSessionId, turnId: 'turn-codex-1' },
        callbacks: { onEvent: () => {}, onExit: () => {} }
      })
      expect(forked.externalSessionId).toBe('thr-fork-1')
      await forked.close()

      // Cancel interrupts an in-flight turn cleanly
      const cancelPromise = handle.prompt({ text: 'WAIT_CANCEL' })
      await new Promise((r) => setTimeout(r, 40))
      await handle.cancel()
      expect((await cancelPromise).stopReason).toBe('cancelled')

      await handle.close()
      expect(revoked).toBe(true)
    } finally {
      await pool.closeAll()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('Claude Code JSONL reader parses history, filters by cwd, and ignores sidechain/meta entries', async () => {
    const root = mkdtempSync(join(tmpdir(), 'pig-claude-hist-'))
    try {
      const repoCwd = join(root, 'my-repo')
      mkdirSync(repoCwd, { recursive: true })
      const projectsDir = join(root, 'projects')
      const slugDir = join(projectsDir, claudeProjectSlug(repoCwd))
      mkdirSync(slugDir, { recursive: true })

      const sid = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee'
      const jsonl = [
        JSON.stringify({ type: 'custom-title', customTitle: 'Fix build pipeline', sessionId: sid }),
        JSON.stringify({ type: 'user', uuid: 'u-meta', isMeta: true, cwd: repoCwd, message: { role: 'user', content: 'hidden meta' } }),
        JSON.stringify({ type: 'user', uuid: 'u-1', isSidechain: false, cwd: repoCwd, message: { role: 'user', content: 'Check package.json' } }),
        JSON.stringify({
          type: 'assistant',
          uuid: 'a-1',
          cwd: repoCwd,
          effort: 'high',
          message: {
            id: 'm-1',
            model: 'claude-sonnet-4-6',
            content: [
              { type: 'thinking', thinking: 'Inspecting package.json' },
              { type: 'tool_use', id: 't-1', name: 'Edit', input: { file_path: '/repo/a.ts', old_string: 'old', new_string: 'new' } },
              { type: 'tool_use', id: 't-2', name: 'TodoWrite', input: { todos: [{ content: 'Update file', status: 'completed' }] } }
            ],
            usage: { input_tokens: 100, cache_read_input_tokens: 50, cache_creation_input_tokens: 0, output_tokens: 40 }
          }
        }),
        JSON.stringify({
          type: 'user',
          uuid: 'u-tr',
          cwd: repoCwd,
          message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't-1', content: 'Applied', is_error: false }] }
        }),
        JSON.stringify({
          type: 'assistant',
          uuid: 'a-2',
          cwd: repoCwd,
          message: { id: 'm-2', content: [{ type: 'text', text: 'Done updating a.ts.' }] }
        }),
        JSON.stringify({ type: 'assistant', uuid: 'side-1', isSidechain: true, cwd: repoCwd, message: { content: [{ type: 'text', text: 'sidechain ignored' }] } })
      ].join('\n')

      writeFileSync(join(slugDir, `${sid}.jsonl`), jsonl, 'utf8')
      expect(hasClaudeSessionFileSync(sid, repoCwd, projectsDir)).toBe(true)

      const parsed = parseClaudeSessionJsonl(jsonl)
      expect(parsed.title).toBe('Fix build pipeline')
      expect(parsed.model).toBe('claude-sonnet-4-6')
      expect(parsed.effort).toBe('high')
      expect(parsed.turns).toHaveLength(1)
      expect(parsed.turns[0]?.userText).toBe('Check package.json')
      expect(parsed.turns[0]?.plan).toEqual([{ content: 'Update file', status: 'completed' }])
      expect(parsed.turns[0]?.blocks.some((b) => b.kind === 'thought' && b.text.includes('Inspecting'))).toBe(true)
      expect(parsed.turns[0]?.blocks.some((b) => b.kind === 'tool' && b.toolCall.content[0]?.type === 'diff')).toBe(true)
      expect(parsed.turns[0]?.blocks.some((b) => b.kind === 'text' && b.text === 'Done updating a.ts.')).toBe(true)
      expect(parsed.turns[0]?.blocks.some((b) => b.kind === 'text' && b.text.includes('sidechain'))).toBe(false)

      const listed = await listClaudeSessions(repoCwd, projectsDir)
      expect(listed).toHaveLength(1)
      expect(listed[0]?.sessionId).toBe(sid)
      expect(listed[0]?.title).toBe('Fix build pipeline')

      const history = await readClaudeSessionHistory(sid, repoCwd, projectsDir)
      expect(history?.turns).toHaveLength(1)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  test('Claude Code stream-json transport supports probe, quota, streaming, can_use_tool approvals, live config changes, fork, and cancel', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pig-claude-test-'))
    try {
      const bin = writeExecutable(dir, 'claude', FAKE_CLAUDE_SCRIPT)

      const probed = await probeClaudeConfigOptions(bin)
      expect(probed.find((o) => o.category === 'model')?.options.map((c) => c.value)).toEqual(['default', 'claude-sonnet-4-6'])
      expect(probed.find((o) => o.category === 'mode')?.options.map((c) => c.value)).toEqual([
        'default',
        'acceptEdits',
        'auto',
        EXTERNAL_AGENT_SKIP_PERMISSIONS_MODE
      ])

      const quota = await fetchClaudeAccountQuota(bin)
      expect(quota.groups).toHaveLength(1)
      expect(quota.groups[0]?.buckets[0]?.remainingFraction).toBeCloseTo(0.6)

      const events: ExternalAgentEvent[] = []
      let revoked = false
      const handle = await createClaudeGuiSession({
        tabId: 'ext:claude:test',
        binaryPath: bin,
        cwd: dir,
        appVersion: '0.0.12',
        claudeProjectsDir: join(dir, 'projects'),
        toolSlotFactory: async () => ({
          token: 'tok-claude',
          env: { binDir: dir, vars: { PIG_TOOL_TOKEN: 'tok-claude' } },
          browserSkillPath: '/tmp/browser/SKILL.md',
          terminalSkillPath: '/tmp/terminal/SKILL.md',
          setFlags: () => {},
          bind: () => {},
          revoke: () => { revoked = true }
        }),
        prepareToolSlot: () => ({
          systemPromptAppend: 'Use pig-ctl',
          allowedDirs: ['/tmp/browser', '/tmp/screenshots', '/tmp/terminal']
        }),
        callbacks: {
          onEvent: (ev) => {
            events.push(ev)
            if (ev.kind === 'permission-request') {
              expect(ev.request.options.map((o) => o.optionId)).toEqual(['allow', 'deny'])
              handle.replyPermission(ev.request.requestId, 'allow')
            }
          },
          onExit: () => {}
        }
      })

      expect(handle.snapshot.commands.some((c) => c.name === 'compact' && c.category === 'command')).toBe(true)
      expect(handle.snapshot.commands.some((c) => c.name === 'custom-skill' && c.category === 'skill')).toBe(true)
      expect(handle.snapshot.usage?.size).toBe(200000)

      await handle.setConfigOption('model', 'claude-sonnet-4-6')
      await handle.setConfigOption('thought_level', 'high')
      await handle.setConfigOption('mode', 'acceptEdits')
      const autoOpts = await handle.setConfigOption('mode', 'auto')
      expect(autoOpts.find((o) => o.category === 'mode')?.currentValue).toBe('auto')

      const res = await handle.prompt({ text: 'NEED_APPROVAL check files' })
      expect(res.stopReason).toBe('end_turn')
      expect(res.usage?.total).toBe(1250)

      const textOut = events.filter((e) => e.kind === 'text-chunk').map((e) => e.text).join('')
      const meta = JSON.parse(textOut.replace('Claude reply: ', ''))
      expect(meta).toMatchObject({
        model: 'claude-sonnet-4-6',
        effort: 'high',
        mode: 'auto',
        hasDefaultPermissionFlag: true,
        addDirs: ['/tmp/browser', '/tmp/screenshots', '/tmp/terminal'],
        hasAppendPrompt: true,
        toolToken: 'tok-claude',
        permBehavior: 'allow'
      })
      expect(events.some((e) => e.kind === 'thought-chunk')).toBe(true)
      expect(events.some((e) => e.kind === 'tool-call' && e.toolCall.status === 'completed')).toBe(true)

      // Mid-turn fork cleanly rejected; tail fork succeeds
      await expect(
        createClaudeGuiSession({
          tabId: 'ext:claude:bad-fork',
          binaryPath: bin,
          cwd: dir,
          appVersion: '0.0.12',
          forkFrom: { sessionId: handle.externalSessionId, messageId: 'm-1' },
          callbacks: { onEvent: () => {}, onExit: () => {} }
        })
      ).rejects.toThrow(/latest reply/i)

      const tailFork = await createClaudeGuiSession({
        tabId: 'ext:claude:tail-fork',
        binaryPath: bin,
        cwd: dir,
        appVersion: '0.0.12',
        claudeProjectsDir: join(dir, 'projects'),
        forkFrom: { sessionId: handle.externalSessionId },
        callbacks: { onEvent: () => {}, onExit: () => {} }
      })
      expect(tailFork.externalSessionId).not.toBe(handle.externalSessionId)
      await tailFork.close()

      // Cancel interrupts active turn cleanly
      const cancelPromise = handle.prompt({ text: 'WAIT_CANCEL' })
      await new Promise((r) => setTimeout(r, 40))
      await handle.cancel()
      expect((await cancelPromise).stopReason).toBe('cancelled')

      await handle.close()
      expect(revoked).toBe(true)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
