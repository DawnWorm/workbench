import type { AgentSettings, Settings } from '@workbeach/shared';
import { AGENT_IDS, type AgentId } from '@workbeach/shared';
import { Store } from '../store/store.js';
import { ValidationError } from '../errors.js';

/** 设置业务逻辑 */
export class SettingsService {
  constructor(private readonly store: Store) {}

  get(): Settings {
    return this.store.getSettings();
  }

  save(input: Partial<Settings>): Settings {
    const current = this.get();
    if (input.theme !== undefined && !['light', 'dark', 'system'].includes(input.theme)) {
      throw new ValidationError('主题模式无效');
    }
    if (input.navPosition !== undefined && !['left', 'top'].includes(input.navPosition)) {
      throw new ValidationError('导航位置无效');
    }
    if (input.agent !== undefined) {
      this.validateAgent(input.agent);
    }
    if (input.language !== undefined && !['zh', 'en'].includes(input.language)) {
      throw new ValidationError('界面语言无效（只能是 zh 或 en）');
    }

    const next: Settings = { ...current, ...input };

    // 智能体设置做一层合并，避免前端只传部分字段时把 perAgent 覆盖掉
    if (input.agent !== undefined) {
      const prev = current.agent ?? { mode: 'chat' as const };
      next.agent = {
        ...prev,
        ...input.agent,
        perAgent: {
          ...(prev.perAgent ?? {}),
          ...(input.agent.perAgent ?? {}),
        },
      };
    }

    this.store.saveSettings(next);
    return next;
  }

  private validateAgent(agent: AgentSettings): void {
    if (agent.mode !== undefined && !['chat', 'terminal'].includes(agent.mode)) {
      throw new ValidationError('交互方式无效（只能是 chat 或 terminal）');
    }
    const activeId = agent.activeId;
    if (activeId !== undefined && activeId !== null && !AGENT_IDS.includes(activeId as AgentId)) {
      throw new ValidationError(`未知智能体: ${String(activeId)}`);
    }
    if (agent.defaultCwd !== undefined && agent.defaultCwd !== '') {
      if (typeof agent.defaultCwd !== 'string' || !agent.defaultCwd.trim()) {
        throw new ValidationError('默认工作目录无效');
      }
    }
  }
}
