import type { AgentSettings, Settings, SkillSyncSettings } from '@workbench/shared';
import { AGENT_IDS, type AgentId } from '@workbench/shared';
import { Store } from '../store/store.js';
import { ValidationError } from '../errors.js';
import { normalizeSearchSettings, withSearchDefaults } from './search.settings.js';

/** 设置业务逻辑 */
export class SettingsService {
  constructor(private readonly store: Store) {}

  get(): Settings {
    const current = this.store.getSettings();
    return { ...current, search: withSearchDefaults(current) };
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
    if (input.skillSync !== undefined) {
      this.validateSkillSync(input.skillSync);
    }
    if (input.runtime !== undefined && (typeof input.runtime !== 'object' || input.runtime === null)) {
      throw new ValidationError('运行时设置无效');
    }
    // Home 必填校验：显式传入时路径不能为空（首次保存前由执行入口拦截）
    if (input.runtime?.home !== undefined) {
      const h = input.runtime.home;
      if (!h || typeof h.path !== 'string' || !h.path.trim()) {
        throw new ValidationError('本机 Home 目录不能为空');
      }
      if (h.source !== 'detected' && h.source !== 'custom') {
        throw new ValidationError('Home 目录来源无效');
      }
    }

    // 查找与索引：目录存在性 / 根目录 / 嵌套去重 / 类型组 / OCR 联动 / 数值范围
    const normalizedSearch = input.search !== undefined ? normalizeSearchSettings(input.search) : undefined;

    const next: Settings = { ...current, ...input };
    if (normalizedSearch) next.search = normalizedSearch;

    // 运行时设置按语言深合并：只改 Python 时不能清掉 Node / Java 的配置
    if (input.runtime !== undefined) {
      const prev = current.runtime ?? {};
      const incoming = input.runtime;
      const mergeMap = <T>(a: Record<string, T> | undefined, b: Record<string, T> | undefined) => ({
        ...(a ?? {}),
        ...(b ?? {}),
      });
      next.runtime = {
        interpreters: mergeMap(prev.interpreters, incoming.interpreters),
        vmArgs: mergeMap(prev.vmArgs, incoming.vmArgs),
        env: {
          ...(prev.env ?? {}),
          ...Object.fromEntries(
            Object.entries(incoming.env ?? {}).map(([k, v]) => {
              const key = k as keyof NonNullable<typeof prev.env>;
              return [k, { ...(prev.env?.[key] ?? {}), ...(v ?? {}) }];
            }),
          ),
        },
        commonEnv: { ...(prev.commonEnv ?? {}), ...(incoming.commonEnv ?? {}) },
        detected: { ...(prev.detected ?? {}), ...(incoming.detected ?? {}) },
        versions: { ...(prev.versions ?? {}), ...(incoming.versions ?? {}) },
        // Home 单独处理：显式传入才覆盖，避免被空对象吞掉；null/undefined 保留原值
        home: incoming.home !== undefined ? incoming.home : prev.home,
      };
      // 仅显式传入 runtime 时自增；其他设置变更不影响快照版本
      next.settingsVersion = (current.settingsVersion ?? 0) + 1;
    }

    // 技能同步设置做一层合并，旧数据缺字段时补默认值
    if (input.skillSync !== undefined) {
      next.skillSync = {
        ...(current.skillSync ?? { scope: 'project', autoOnActivate: true }),
        ...input.skillSync,
      };
    }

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

  private validateSkillSync(skillSync: SkillSyncSettings): void {
    if (!skillSync || typeof skillSync !== 'object') {
      throw new ValidationError('技能同步设置无效');
    }
    if (!['project', 'user', 'both'].includes(skillSync.scope)) {
      throw new ValidationError('技能同步层级无效（只能是 project / user / both）');
    }
    if (typeof skillSync.autoOnActivate !== 'boolean') {
      throw new ValidationError('技能自动同步开关无效');
    }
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
    // 单轮最长时长：0 / 未传 = 使用服务端默认；否则必须是 1–240 的整数
    const turnTimeoutMin = agent.turnTimeoutMin;
    if (turnTimeoutMin !== undefined && turnTimeoutMin !== 0) {
      if (!Number.isInteger(turnTimeoutMin) || turnTimeoutMin < 1 || turnTimeoutMin > 240) {
        throw new ValidationError('单轮最长时长需为 1–240 的整数（0 表示默认）');
      }
    }
  }
}
