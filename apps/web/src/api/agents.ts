import type {
  AgentAvailability,
  AgentChatEvent,
  AgentOptionsPayload,
  AgentSessionSummary,
  AgentSettings,
  AgentUsageSummary,
  Settings,
} from '@workbeach/shared';
import { api } from './client';

export interface StoredSessionMessage {
  seq: number;
  turn: number;
  kind: string;
  createdAt: number;
  event: AgentChatEvent;
}

/** 智能体相关接口（探测 / 选项 / 设置 / 用量 / 会话历史） */
export const agentsApi = {
  list: (refresh = false) =>
    api.get<{ agents: AgentAvailability[]; refreshedAt: number }>(
      `/api/agents${refresh ? '?refresh=1' : ''}`,
    ),

  options: (id: string, refresh = false) =>
    api.get<AgentOptionsPayload>(
      `/api/agents/${encodeURIComponent(id)}/options${refresh ? '?refresh=1' : ''}`,
    ),

  getSettings: () => api.get<Settings>('/api/settings'),

  saveAgentSettings: (agent: Partial<AgentSettings>) =>
    api.put<Settings>('/api/settings', { agent }),

  usageSummary: () => api.get<AgentUsageSummary>('/api/usage/summary'),

  // ---------- 会话历史 ----------

  sessions: (limit = 100) =>
    api.get<{ sessions: AgentSessionSummary[] }>(`/api/agent-sessions?limit=${limit}`),

  sessionMessages: (id: string) =>
    api.get<{ messages: StoredSessionMessage[] }>(
      `/api/agent-sessions/${encodeURIComponent(id)}/messages`,
    ),

  renameSession: (id: string, title: string) =>
    api.put<AgentSessionSummary>(`/api/agent-sessions/${encodeURIComponent(id)}`, { title }),

  deleteSession: (id: string) =>
    api.del<{ ok: boolean }>(`/api/agent-sessions/${encodeURIComponent(id)}`),
};
