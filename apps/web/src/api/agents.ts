import type {
  AgentAvailability,
  AgentChatEvent,
  AgentOptionsPayload,
  AgentSessionSummary,
  AgentSettings,
  AgentSkillSummary,
  AgentUsageSummary,
  Settings,
} from '@workbench/shared';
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

  /** 当前智能体已同步的技能（/ 菜单用） */
  skills: (id: string, scope: 'project' | 'user' | 'both' = 'both') =>
    api.get<{ skills: AgentSkillSummary[] }>(
      `/api/agents/${encodeURIComponent(id)}/skills?scope=${scope}`,
    ),

  // ---------- 会话历史 ----------

  sessions: (limit = 100, agentId?: string) =>
    api.get<{ sessions: AgentSessionSummary[] }>(
      `/api/agent-sessions?limit=${limit}${agentId ? `&agentId=${encodeURIComponent(agentId)}` : ''}`,
    ),

  /** @ 引用文件：工作目录下的相对路径列表（按 q 过滤） */
  listFiles: (dir: string, q: string, limit = 20) =>
    api.get<{ dir: string; files: string[] }>(
      `/api/agents/files?dir=${encodeURIComponent(dir)}&q=${encodeURIComponent(q)}&limit=${limit}`,
    ),

  sessionMessages: (id: string) =>
    api.get<{ messages: StoredSessionMessage[] }>(
      `/api/agent-sessions/${encodeURIComponent(id)}/messages`,
    ),

  renameSession: (id: string, title: string) =>
    api.put<AgentSessionSummary>(`/api/agent-sessions/${encodeURIComponent(id)}`, { title }),

  deleteSession: (id: string) =>
    api.del<{ ok: boolean }>(`/api/agent-sessions/${encodeURIComponent(id)}`),
};
