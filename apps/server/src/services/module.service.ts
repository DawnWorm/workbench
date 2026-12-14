import { v4 as uuid } from 'uuid';
import type { Module, Pipeline, HealthCheck } from '@workbench/shared';
import { Store } from '../store/store.js';
import { NotFoundError, ValidationError } from '../errors.js';
import { normalizePipeline } from '../engine/step.normalize.js';

export interface ModuleInput {
  name: string;
  description?: string;
  aliases?: string[];
  start?: Pipeline;
  stop?: Pipeline;
  healthChecks?: HealthCheck[];
  openUrl?: string;
  pinned?: boolean;
  favorite?: boolean;
  category?: string;
}
/** 模块业务逻辑：CRUD + 校验，不依赖 HTTP 层 */
export class ModuleService {
  constructor(private readonly store: Store) {}

  list(): Module[] {
    return this.store.listModules();
  }

  get(id: string): Module {
    const m = this.store.getModule(id);
    if (!m) throw new NotFoundError(`模块不存在: ${id}`);
    return m;
  }

  create(input: ModuleInput): Module {
    if (!input.name?.trim()) throw new ValidationError('模块名称不能为空');
    const now = Date.now();
    // 追加到末尾：取当前最大 sortOrder + 1
    const maxOrder = this.store
      .listModules()
      .reduce((max, m) => Math.max(max, m.sortOrder ?? 0), 0);
    const mod: Module = {
      id: uuid(),
      name: input.name.trim(),
      description: input.description ?? '',
      aliases: input.aliases ?? [],
      start: normalizePipeline(input.start ?? { steps: [] })!,
      stop: normalizePipeline(input.stop ?? { steps: [] })!,
      healthChecks: input.healthChecks ?? [],
      openUrl: input.openUrl,
      pinned: input.pinned ?? false,
      favorite: input.favorite ?? false,
      category: input.category?.trim() || undefined,
      sortOrder: maxOrder + 1,
      createdAt: now,
      updatedAt: now,
    };
    this.store.createModule(mod);
    return mod;
  }

  /** 批量重排（组内序号由前端计算） */
  reorder(order: Record<string, number>): void {
    this.store.reorderModules(order);
  }

  update(id: string, input: Partial<ModuleInput>): Module {
    const existing = this.get(id);
    if (input.name !== undefined && !input.name.trim()) {
      throw new ValidationError('模块名称不能为空');
    }
    const updated: Module = {
      ...existing,
      ...(input.name !== undefined ? { name: input.name.trim() } : {}),
      ...(input.description !== undefined ? { description: input.description } : {}),
      ...(input.aliases !== undefined ? { aliases: input.aliases } : {}),
      ...(input.start !== undefined ? { start: normalizePipeline(input.start)! } : {}),
      ...(input.stop !== undefined ? { stop: normalizePipeline(input.stop)! } : {}),
      ...(input.healthChecks !== undefined ? { healthChecks: input.healthChecks } : {}),
      ...(input.openUrl !== undefined ? { openUrl: input.openUrl } : {}),
      ...(input.pinned !== undefined ? { pinned: input.pinned } : {}),
      ...(input.favorite !== undefined ? { favorite: input.favorite } : {}),
      ...(input.category !== undefined ? { category: input.category.trim() || undefined } : {}),
      updatedAt: Date.now(),
    };
    this.store.updateModule(updated);
    return updated;
  }

  remove(id: string): void {
    this.get(id);
    this.store.deleteModule(id);
  }
}
