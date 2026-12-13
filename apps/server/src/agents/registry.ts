import type { AgentId } from '@workbeach/shared';
import type { AgentProvider } from './types.js';
import { ClaudeProvider } from './providers/claude.provider.js';
import { WorkbuddyCodeProvider } from './providers/workbuddy-code.provider.js';
import { CodexProvider } from './providers/codex.provider.js';
import { QoderProvider } from './providers/qoder.provider.js';
import { TraeProvider } from './providers/trae.provider.js';
import { DshProvider } from './providers/dsh.provider.js';

/**
 * 注册表：新增一个智能体 = 写一个 provider 文件 + 在这里加一行。
 * 核心层永远只通过 getProvider 拿接口，不认识具体实现。
 */
const PROVIDERS: AgentProvider[] = [
  new ClaudeProvider(),
  new WorkbuddyCodeProvider(),
  new CodexProvider(),
  new QoderProvider(),
  new TraeProvider(),
  new DshProvider(),
];

const BY_ID = new Map<string, AgentProvider>(PROVIDERS.map((p) => [p.id, p]));

/** 无可用智能体时的回落顺序 */
export const DEFAULT_AGENT_ORDER: AgentId[] = [
  'claude',
  'workbuddy-code',
  'codex',
  'qoder',
  'trae',
  'dsh',
];

export function listProviders(): AgentProvider[] {
  return PROVIDERS;
}

export function getProvider(id: string): AgentProvider | undefined {
  return BY_ID.get(id);
}
