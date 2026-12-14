import type { AgentUsage } from '@workbench/shared';

/** 一轮用量的明细行（写主库 agent_usage） */
export interface UsageRow {
  id: string;
  sessionId: string;
  turn: number;
  agentId: string;
  model?: string;
  modelReported?: string;
  permissionMode?: string;
  cliVersion?: string;
  project?: string;
  mode: 'chat' | 'terminal';
  status: 'ok' | 'error' | 'cancelled';
  startedAt: number;
  endedAt: number;
  durationMs?: number;
  apiDurationMs?: number;
  ttftMs?: number;
  numTurns?: number;
  inputTokens?: number;
  outputTokens?: number;
  cacheReadTokens?: number;
  cacheCreationTokens?: number;
  reasoningTokens?: number;
  costUsd?: number;
  credits?: number;
  costBasis?: 'reported' | 'estimated' | 'unknown';
  usageSource: AgentUsage['source'];
  toolCalls: number;
  commandCalls: number;
  commandFailures: number;
  fileChanges: number;
  errors: number;
  envSummary?: string;
  rawUsage?: string;
}
