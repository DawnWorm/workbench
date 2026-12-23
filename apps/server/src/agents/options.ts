import type { AgentOptionsPayload, AgentPermissionOption } from '@workbench/shared';
import type { AgentDetector } from './detector.js';
import { getProvider } from './registry.js';

/**
 * 模型 / 权限选项服务。
 * 模型来源随智能体能力不同（动态命令 / 配置文件 / 静态），失败一律降级为「跟随默认 + 可自定义」，
 * 绝不阻塞 UI，也不因为探测失败报错。
 */
export class AgentOptionsService {
  private readonly cache = new Map<string, { at: number; data: AgentOptionsPayload }>();

  constructor(
    private readonly detector: AgentDetector,
    private readonly ttlMs = 10 * 60_000,
  ) {}

  async get(id: string, opts: { refresh?: boolean; cwd?: string } = {}): Promise<AgentOptionsPayload> {
    const provider = getProvider(id);
    if (!provider) throw new Error(`未知智能体: ${id}`);

    const permissions: AgentPermissionOption[] = provider.permissions.map((p) => ({
      id: p.id,
      label: p.label,
      risk: p.risk,
      description: p.description,
    }));
    const slashCommands = provider.slashCommands;

    if (!opts.refresh) {
      const cached = this.cache.get(id);
      if (cached && Date.now() - cached.at < this.ttlMs) {
        return { models: cached.data.models, permissions, slashCommands };
      }
    }

    const resolved = await this.detector.resolve(id);
    if (!resolved) {
      return {
        models: {
          source: 'none',
          items: [{ id: '', label: '跟随 CLI 默认', isDefault: true }],
          allowCustom: provider.capabilities.allowCustomModel,
          fetchedAt: Date.now(),
          note: '该智能体当前不可用，安装后可获取模型列表',
        },
        permissions,
        slashCommands,
      };
    }

    let models;
    try {
      models = await provider.listModels({
        bin: resolved.bin,
        platform: resolved.platform,
        cwd: opts.cwd,
      });
    } catch (err) {
      models = {
        source: 'none' as const,
        items: [{ id: '', label: '跟随 CLI 默认', isDefault: true }],
        allowCustom: provider.capabilities.allowCustomModel,
        fetchedAt: Date.now(),
        note: `获取模型列表失败：${(err as Error)?.message ?? '未知错误'}`,
      };
    }

    this.cache.set(id, { at: Date.now(), data: { models, permissions, slashCommands } });
    return { models, permissions, slashCommands };
  }

  invalidate(): void {
    this.cache.clear();
  }
}
