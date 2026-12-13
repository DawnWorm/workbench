import { randomUUID } from 'node:crypto';
import type { ChatSession, SessionEndPayload } from '../session/chat.session.js';
import type { UsageRow } from './types.js';

/**
 * 由一次会话的结束负载构造用量明细。
 * 规则：CLI 没报的字段保持 undefined（落库为 NULL），绝不写 0 冒充实测值。
 */
export function buildUsageRow(
  session: ChatSession,
  end: SessionEndPayload,
  extra: { modelReported?: string } = {},
): UsageRow {
  // 0 视为「CLI 未上报」而非真实耗时（部分本地模型返回 0）
  const usage = end.usage;
  const durationMs =
    usage?.durationMs && usage.durationMs > 0
      ? usage.durationMs
      : Math.max(0, end.endedAt - end.startedAt);

  return {
    id: randomUUID(),
    sessionId: session.id,
    turn: 1,
    agentId: session.agentId,
    model: session.model,
    modelReported: extra.modelReported ?? session.reportedModel,
    permissionMode: session.permissionMode,
    cliVersion: session.envSummary?.cliVersion,
    project: session.cwd,
    mode: 'chat',
    status: end.status,
    startedAt: end.startedAt,
    endedAt: end.endedAt,
    durationMs,
    apiDurationMs: usage?.apiDurationMs,
    ttftMs: usage?.ttftMs,
    numTurns: usage?.numTurns,
    inputTokens: usage?.inputTokens,
    outputTokens: usage?.outputTokens,
    cacheReadTokens: usage?.cacheReadTokens,
    cacheCreationTokens: usage?.cacheCreationTokens,
    reasoningTokens: usage?.reasoningTokens,
    costUsd: usage?.costUsd,
    credits: usage?.credits,
    costBasis: usage?.costBasis,
    usageSource: usage?.source ?? 'unavailable',
    toolCalls: end.counters.toolCalls,
    commandCalls: end.counters.commandCalls,
    commandFailures: end.counters.commandFailures,
    fileChanges: end.counters.fileChanges,
    errors: end.counters.errors,
    envSummary: session.envSummary ? JSON.stringify(session.envSummary) : undefined,
    rawUsage: usage ? JSON.stringify(usage).slice(0, 2048) : undefined,
  };
}
