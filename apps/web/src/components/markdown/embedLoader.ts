import type { PipelineDef, Tool } from '@workbench/shared';
import { api } from '../../api/client';
import type { EmbedSpec } from './embedParser';

/** 加载到的嵌入实体；`ambiguous` 表示按名称匹配到多个同名实体（已取排序最前） */
export type EmbedEntity =
  | { kind: 'tool'; tool: Tool; ambiguous?: boolean }
  | { kind: 'pipeline'; pipeline: PipelineDef; ambiguous?: boolean };

/** 数据获取接口：默认走 api client，单测可注入假实现 */
export interface EmbedApi {
  getTool(id: string): Promise<Tool>;
  getPipeline(id: string): Promise<PipelineDef>;
  listTools(): Promise<Tool[]>;
  listPipelines(): Promise<PipelineDef[]>;
}

export interface EmbedLoader {
  loadEmbedEntity(spec: EmbedSpec): Promise<EmbedEntity | null>;
  loadEntityById(kind: EmbedSpec['kind'], id: string): Promise<EmbedEntity>;
  loadEntityByName(kind: EmbedSpec['kind'], name: string): Promise<EmbedEntity | null>;
  /** 清空缓存（重试时使用） */
  clear(): void;
}

const defaultApi: EmbedApi = {
  getTool: (id) => api.get<Tool>(`/api/tools/${id}`, { noRetry: true }),
  getPipeline: (id) => api.get<PipelineDef>(`/api/pipelines/${id}`, { noRetry: true }),
  listTools: () => api.get<Tool[]>('/api/tools', { noRetry: true }),
  listPipelines: () => api.get<PipelineDef[]>('/api/pipelines', { noRetry: true }),
};

/** 判断加载错误是否为「实体不存在」（404） */
export function isNotFoundError(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { status?: number }).status === 404;
}

/** 名称精确匹配；重名时取 sortOrder 最小者并标记 ambiguous */
function matchByName<T extends { name: string; sortOrder?: number }>(items: T[], name: string): { hit: T; ambiguous: boolean } | null {
  const target = name.trim();
  const matched = items.filter((it) => it.name.trim() === target);
  if (matched.length === 0) return null;
  matched.sort((a, b) => (a.sortOrder ?? Number.MAX_SAFE_INTEGER) - (b.sortOrder ?? Number.MAX_SAFE_INTEGER));
  return { hit: matched[0], ambiguous: matched.length > 1 };
}

/**
 * 创建嵌入数据加载器。
 *
 * 两级缓存：详情 key = `${kind}:${id}`，列表 key = `${kind}-list`；
 * 缓存 Promise 实现并发去重，失败时移除以便重试。
 */
export function createEmbedLoader(fetchApi: EmbedApi = defaultApi): EmbedLoader {
  const cache = new Map<string, Promise<unknown>>();

  const cached = <T,>(key: string, load: () => Promise<T>): Promise<T> => {
    const hit = cache.get(key);
    if (hit) return hit as Promise<T>;
    const promise = load().catch((err) => {
      cache.delete(key);
      throw err;
    });
    cache.set(key, promise);
    return promise;
  };

  const loadList = (kind: EmbedSpec['kind']): Promise<Tool[] | PipelineDef[]> =>
    cached<Tool[] | PipelineDef[]>(`${kind}-list`, () =>
      kind === 'tool' ? fetchApi.listTools() : fetchApi.listPipelines(),
    );

  const loadEntityById = (kind: EmbedSpec['kind'], id: string): Promise<EmbedEntity> =>
    cached<EmbedEntity>(`${kind}:${id}`, async () => {
      if (kind === 'tool') return { kind: 'tool', tool: await fetchApi.getTool(id) };
      return { kind: 'pipeline', pipeline: await fetchApi.getPipeline(id) };
    });

  const loadEntityByName = async (kind: EmbedSpec['kind'], name: string): Promise<EmbedEntity | null> => {
    const items = await loadList(kind);
    if (kind === 'tool') {
      const found = matchByName(items as Tool[], name);
      return found ? { kind: 'tool', tool: found.hit, ambiguous: found.ambiguous } : null;
    }
    const found = matchByName(items as PipelineDef[], name);
    return found ? { kind: 'pipeline', pipeline: found.hit, ambiguous: found.ambiguous } : null;
  };

  const loadEmbedEntity = (spec: EmbedSpec): Promise<EmbedEntity | null> =>
    spec.id ? loadEntityById(spec.kind, spec.id) : loadEntityByName(spec.kind, spec.name ?? '');

  return {
    loadEmbedEntity,
    loadEntityById,
    loadEntityByName,
    clear: () => cache.clear(),
  };
}

/** 全局默认实例（组件使用；缓存随页面生命周期存在） */
export const embedLoader = createEmbedLoader();

export const loadEmbedEntity = embedLoader.loadEmbedEntity;
export const loadEntityById = embedLoader.loadEntityById;
export const loadEntityByName = embedLoader.loadEntityByName;
