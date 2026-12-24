import type { FastifyInstance } from 'fastify';
import {
  RAG_DEFAULT_BUDGET_CHARS,
  RAG_DEFAULT_MAX_PER_DOC,
  RAG_DEFAULT_TIME_BUDGET_MS,
  RAG_DEFAULT_TOP_K,
  RAG_MAX_KEYWORDS,
  RAG_MAX_QUERY_CHARS,
  RAG_MAX_TIME_BUDGET_MS,
  RAG_MIN_TIME_BUDGET_MS,
  type RagRetrieveRequest,
} from '@workbench/shared';
import { AppError } from '../errors.js';
import type { SettingsService } from '../services/settings.service.js';
import type { RagService } from '../search/rag/rag.service.js';
import { resolveScope } from './search.routes.js';

const badQuery = (message: string): AppError => new AppError('INVALID_QUERY', message, 400);

function asRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw badQuery('请求体必须是 JSON 对象');
  return value as Record<string, unknown>;
}

function asInteger(value: unknown, fallback: number, min: number, max: number, label: string): number {
  if (value === undefined) return fallback;
  if (typeof value !== 'number' || !Number.isInteger(value)) throw badQuery(`${label}必须是整数`);
  if (value < min || value > max) throw badQuery(`${label}需在 ${min}–${max} 之间`);
  return value;
}

function asBoolean(value: unknown, fallback: boolean, label: string): boolean {
  if (value === undefined) return fallback;
  if (typeof value !== 'boolean') throw badQuery(`${label}必须是布尔值`);
  return value;
}

function asStringArray(value: unknown, label: string, max: number): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw badQuery(`${label}必须是字符串数组`);
  const items: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string') throw badQuery(`${label}必须是字符串数组`);
    const trimmed = item.trim();
    if (trimmed) items.push(trimmed);
  }
  if (items.length > max) throw badQuery(`${label}最多 ${max} 项`);
  return items;
}

/**
 * RAG 只读接口（contracts §1–§2）：
 * - POST /api/rag/retrieve：参数非法 400 INVALID_QUERY；作用域越界 400 INVALID_SCOPE；
 *   其余不可用场景 200 + degraded。
 * - GET /api/rag/status：恒 200。
 */
export function registerRagRoutes(
  app: FastifyInstance,
  deps: { rag: RagService; settings: SettingsService },
): void {
  app.post<{ Body: unknown }>('/api/rag/retrieve', async (req, reply) => {
    const body = asRecord(req.body);

    if (typeof body.query !== 'string') throw badQuery('查询不能为空');
    const query = body.query.trim();
    if (!query) throw badQuery('查询不能为空');
    if (query.length > RAG_MAX_QUERY_CHARS) {
      throw badQuery(`查询长度不能超过 ${RAG_MAX_QUERY_CHARS} 字符`);
    }

    const keywords = asStringArray(body.keywords, 'keywords', RAG_MAX_KEYWORDS);
    const topK = asInteger(body.topK, RAG_DEFAULT_TOP_K, 1, 50, 'topK');
    const budgetChars = asInteger(body.budgetChars, RAG_DEFAULT_BUDGET_CHARS, 1000, 32000, 'budgetChars');
    const maxPerDoc = asInteger(body.maxPerDoc, RAG_DEFAULT_MAX_PER_DOC, 1, 5, 'maxPerDoc');
    const timeBudgetMs = asInteger(
      body.timeBudgetMs,
      RAG_DEFAULT_TIME_BUDGET_MS,
      RAG_MIN_TIME_BUDGET_MS,
      RAG_MAX_TIME_BUDGET_MS,
      'timeBudgetMs',
    );
    const dirs = asStringArray(body.dirs, 'dirs', 50);
    const requestedTypes = asStringArray(body.types, 'types', 5);
    const includeNotes = asBoolean(body.includeNotes, true, 'includeNotes');
    const includeOcr = asBoolean(body.includeOcr, true, 'includeOcr');

    let scope: ReturnType<typeof resolveScope>;
    try {
      const settings = deps.settings.get();
      // 未显式传类型时按「已启用的索引类型」检索：
      // RAG 只查已建索引的文件，空类型会被服务层判为 scope_empty（技能默认不传 --types）。
      const types =
        requestedTypes.length > 0 ? requestedTypes : (settings.search?.index.typeGroups ?? []);
      scope = resolveScope(settings, dirs, types);
    } catch (err) {
      throw new AppError('INVALID_SCOPE', (err as Error).message, 400);
    }

    const request: RagRetrieveRequest = {
      query,
      keywords: keywords.length > 0 ? keywords : undefined,
      topK,
      budgetChars,
      maxPerDoc,
      timeBudgetMs,
      dirs: scope.dirs,
      types: scope.types,
      includeNotes,
      includeOcr,
    };
    return reply.send(await deps.rag.retrieve(request, scope));
  });

  app.get('/api/rag/status', async (_req, reply) => {
    return reply.send(deps.rag.getStatus());
  });
}
