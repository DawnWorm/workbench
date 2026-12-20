import type { AgentId, Settings, SkillSyncResult, SkillSyncScope, SkillSyncSettings } from '@workbench/shared';
import { api } from './client';

export interface SkillSyncPayload {
  agentId: AgentId;
  scope: SkillSyncScope;
  projectRoot?: string;
  overwrite?: string[];
  saveAs?: Record<string, string>;
}

/** 技能同步相关接口 */
export const skillsApi = {
  sync: (payload: SkillSyncPayload) => api.post<SkillSyncResult>('/api/skills/sync', payload),

  saveSettings: (skillSync: SkillSyncSettings) => api.put<Settings>('/api/settings', { skillSync }),
};
