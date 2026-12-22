import { buildMatchExpr, parseSearchQuery } from '@workbench/shared';

/** 长中文滑窗参数（design D1，先用样例集校准） */
const CJK_WINDOW_CHARS = 4;
const CJK_WINDOW_STEP = 2;
const CJK_WINDOW_MIN_LENGTH = 6;

const CJK_ONLY_RE = /^[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]+$/;

export interface QueryPlan {
  /** 生效的原始词项（长中文保留原词，便于回显） */
  keywords: string[];
  /** FTS 表达式（长中文已展开为滑窗子词） */
  exprs: string[];
  /** 覆盖度基准：多关键词时为各词项；长中文为滑窗子词 */
  subterms: string[];
  /** 严格 AND 表达式（先执行） */
  andExpr: string | null;
  /** OR 兜底表达式（AND 结果不足 topK × 2 时执行） */
  orExpr: string | null;
  /** 'all' = 仅严格 AND；'any' = 使用了 OR 兜底（由服务端回填） */
  mode: 'any' | 'all';
}

/** 长中文按 4 字窗口、步长 2 拆子词；非长中文返回 null */
function splitLongCjk(term: string): string[] | null {
  if (term.length < CJK_WINDOW_MIN_LENGTH || !CJK_ONLY_RE.test(term)) return null;
  const windows: string[] = [];
  for (let i = 0; i + CJK_WINDOW_CHARS <= term.length; i += CJK_WINDOW_STEP) {
    windows.push(term.slice(i, i + CJK_WINDOW_CHARS));
  }
  return windows.length > 0 ? windows : null;
}

/**
 * 查询规划（D1）：关键词优先、parseSearchQuery 兜底；
 * 单个长中文（≥6 字）按 4 字滑窗拆子词；严格 AND 优先、OR 兜底。
 * 无有效词项时 exprs 为空，由调用方映射 `no_effective_term`。
 */
export function planQuery(query: string, keywords?: string[]): QueryPlan {
  const rawTerms = (keywords ?? [])
    .map((item) => item.trim())
    .filter(Boolean);
  const terms = rawTerms.length > 0 ? rawTerms : parseSearchQuery(query).map((term) => term.text);

  const effective: string[] = [];
  const exprs: string[] = [];
  let subterms: string[] = [];

  for (const term of terms) {
    const windows = terms.length === 1 ? splitLongCjk(term) : null;
    if (windows) {
      const windowExprs: string[] = [];
      for (const window of windows) {
        const { expr } = buildMatchExpr(window);
        if (expr) windowExprs.push(expr);
      }
      if (windowExprs.length > 0) {
        effective.push(term);
        exprs.push(...windowExprs);
        subterms = windows;
      }
      continue;
    }

    const { expr } = buildMatchExpr(term);
    if (!expr) continue;
    effective.push(term);
    exprs.push(expr);
    subterms.push(term);
  }

  return {
    keywords: effective,
    exprs,
    subterms,
    andExpr: exprs.length > 0 ? exprs.join(' AND ') : null,
    orExpr: exprs.length > 0 ? exprs.join(' OR ') : null,
    mode: 'all',
  };
}
