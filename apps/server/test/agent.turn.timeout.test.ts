/**
 * 单轮超时可配置（agent-turn-timeout）单测：
 * 配置解析 / 设置校验 / 优先级解析 / 会话装配。
 * 运行：pnpm --filter @workbench/server exec tsx test/agent.turn.timeout.test.ts
 */
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadConfig } from '../src/config.js';
import { Store } from '../src/store/store.js';
import { SettingsService } from '../src/services/settings.service.js';
import { AgentService, resolveTurnTimeoutMs } from '../src/services/agent.service.js';
import { SessionManager } from '../src/agents/session/session.manager.js';
import type { ChatSession, ChatSessionInit } from '../src/agents/session/chat.session.js';
import type { AgentDetector } from '../src/agents/detector.js';
import type { AgentOptionsService } from '../src/agents/options.js';
import type { AgentSessionHistoryService } from '../src/services/agent-session.service.js';

const MINUTE = 60_000;

/** 环境变量临时覆盖：跑完恢复原值（含「原本未设置」） */
function withEnv(value: string | undefined, fn: () => void): void {
  const prev = process.env.AGENT_TURN_TIMEOUT_MS;
  if (value === undefined) delete process.env.AGENT_TURN_TIMEOUT_MS;
  else process.env.AGENT_TURN_TIMEOUT_MS = value;
  try {
    fn();
  } finally {
    if (prev === undefined) delete process.env.AGENT_TURN_TIMEOUT_MS;
    else process.env.AGENT_TURN_TIMEOUT_MS = prev;
  }
}

function throws(fn: () => unknown, label: string): void {
  let thrown = false;
  try {
    fn();
  } catch {
    thrown = true;
  }
  assert.equal(thrown, true, `${label} 应被拒绝`);
}

/** 只捕获 create 入参，返回最小 ChatSession 替身（不真正 spawn） */
class CapturingSessions extends SessionManager {
  lastInit?: ChatSessionInit;

  override create(init: ChatSessionInit): ChatSession {
    this.lastInit = init;
    return new EventEmitter() as unknown as ChatSession;
  }
}

async function main(): Promise<void> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-turn-timeout-'));
  const store = new Store(dir);
  try {
    // ---------- 5.1 配置解析 ----------
    withEnv(undefined, () => {
      assert.equal(loadConfig().agentTurnTimeoutMs, 60 * MINUTE, '未设置 → 60 分钟');
    });
    withEnv('1800000', () => {
      assert.equal(loadConfig().agentTurnTimeoutMs, 30 * MINUTE, '合法值生效');
    });
    for (const bad of ['59999', '14400001', 'abc', '1.5']) {
      withEnv(bad, () => {
        assert.equal(loadConfig().agentTurnTimeoutMs, 60 * MINUTE, `非法值 ${bad} 回退 60 分钟`);
      });
    }

    const settingsService = new SettingsService(store);

    // ---------- 5.2 设置校验 ----------
    for (const ok of [undefined, 0, 1, 240]) {
      settingsService.save({ agent: { mode: 'chat', turnTimeoutMin: ok } });
      assert.equal(store.getSettings().agent?.turnTimeoutMin, ok, `${String(ok)} 应通过校验`);
    }
    for (const bad of [-1, 241, 1.5]) {
      throws(
        () => settingsService.save({ agent: { mode: 'chat', turnTimeoutMin: bad } }),
        `turnTimeoutMin=${bad}`,
      );
    }

    // ---------- 5.3 优先级解析 ----------
    assert.equal(resolveTurnTimeoutMs(90, 30 * MINUTE), 90 * MINUTE, '设置 90 > env 30');
    assert.equal(resolveTurnTimeoutMs(0, 30 * MINUTE), 30 * MINUTE, '设置 0 → env 30');
    assert.equal(resolveTurnTimeoutMs(undefined, 30 * MINUTE), 30 * MINUTE, '未设置 → env');
    withEnv(undefined, () => {
      assert.equal(
        resolveTurnTimeoutMs(undefined, loadConfig().agentTurnTimeoutMs),
        60 * MINUTE,
        '都为空 → 60',
      );
    });

    // ---------- 5.4 会话装配：sessions.create 收到期望 maxDurationMs ----------
    const detector = {
      get: async (id: string) => ({
        id,
        displayName: 'Claude',
        vendor: 'anthropic',
        description: '',
        available: true,
        path: 'claude',
      }),
      resolve: async (id: string) => ({ agentId: id, bin: 'claude', version: '1.0.0', platform: 'win32' }),
    } as unknown as AgentDetector;
    const history = {
      ensureSession: () => ({ appSessionId: 's1', turn: 1 }),
      recordUserMessage: () => undefined,
      attach: () => undefined,
    } as unknown as AgentSessionHistoryService;
    const sessions = new CapturingSessions();
    const agentService = new AgentService(
      store,
      detector,
      {} as AgentOptionsService,
      sessions,
      history,
      30 * MINUTE, // env 默认 30 分钟
    );

    settingsService.save({ agent: { mode: 'chat', turnTimeoutMin: 90 } });
    await agentService.startTurn({ agentId: 'claude', prompt: 'hi' });
    assert.equal(sessions.lastInit?.maxDurationMs, 90 * MINUTE, '设置 90 优先于 env 30');

    settingsService.save({ agent: { mode: 'chat', turnTimeoutMin: 0 } });
    await agentService.startTurn({ agentId: 'claude', prompt: 'hi' });
    assert.equal(sessions.lastInit?.maxDurationMs, 30 * MINUTE, '设置 0 回落到 env 30');

    console.log('agent.turn.timeout.test OK');
  } finally {
    // Windows 下 SQLite 文件句柄未释放会 EPERM：先关连接再清理，失败不影响断言结果
    try {
      store.close();
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      /* 临时目录清理失败可忽略 */
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
