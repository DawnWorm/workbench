import type { AgentAvailability, AgentId } from '@workbench/shared';
import type { AgentProvider, PlatformName } from './types.js';
import { toPlatformName } from './base/exec.resolver.js';
import { getProvider, listProviders } from './registry.js';

export interface ResolvedBin {
  agentId: AgentId;
  bin: string;
  version?: string;
  platform: PlatformName;
}

/**
 * 环境探测（绿点 / 灰点）。
 * - 结果按 TTL 缓存，`refresh` 强制重扫
 * - 单个智能体探测失败不影响其他（allSettled）
 */
export class AgentDetector {
  private readonly cache = new Map<string, { at: number; data: AgentAvailability }>();
  private readonly bins = new Map<string, ResolvedBin>();

  constructor(private readonly ttlMs = 60_000) {}

  get platform(): PlatformName {
    return toPlatformName(process.platform);
  }

  async list(opts: { refresh?: boolean } = {}): Promise<AgentAvailability[]> {
    const results = await Promise.all(
      listProviders().map((provider) => this.get(provider.id, opts).catch((err) => asFailure(provider, err))),
    );
    return results;
  }

  async get(id: string, opts: { refresh?: boolean } = {}): Promise<AgentAvailability> {
    const provider = getProvider(id);
    if (!provider) {
      throw new Error(`未知智能体: ${id}`);
    }

    const cached = this.cache.get(id);
    if (!opts.refresh && cached && Date.now() - cached.at < this.ttlMs) {
      return cached.data;
    }

    let data: AgentAvailability;
    try {
      data = await provider.detect({ platform: this.platform, env: process.env });
    } catch (err) {
      data = asFailure(provider, err);
    }

    this.cache.set(id, { at: Date.now(), data });
    if (data.available && data.path) {
      this.bins.set(id, {
        agentId: provider.id,
        bin: data.path,
        version: data.version,
        platform: this.platform,
      });
    } else {
      this.bins.delete(id);
    }
    return data;
  }

  /** 取已解析的可执行路径（会话启动前调用，确保探测过） */
  async resolve(id: string): Promise<ResolvedBin | undefined> {
    const cached = this.bins.get(id);
    if (cached) return cached;
    const availability = await this.get(id);
    return availability.available ? this.bins.get(id) : undefined;
  }

  /** 供设置页「重新检测」用：清缓存 */
  invalidate(): void {
    this.cache.clear();
    this.bins.clear();
  }
}

function asFailure(provider: AgentProvider, err: unknown): AgentAvailability {
  return {
    id: provider.id,
    displayName: provider.displayName,
    vendor: provider.vendor,
    description: provider.description,
    available: false,
    reasonCode: 'detect_failed',
    reason: `探测异常：${(err as Error)?.message ?? '未知错误'}`,
    capabilities: provider.capabilities,
  };
}
