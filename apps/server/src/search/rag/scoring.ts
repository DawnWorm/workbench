/**
 * 打分与打包（design D5 / §6）：
 * score = 0.55 * coverage + 0.25 * bm25Norm + 0.12 * titleHit + 0.08 * proximity
 * 覆盖度不足（多关键词时 < 0.5）由调用方过滤；同文档后续块乘 0.85 递增惩罚。
 */

const W_COVERAGE = 0.55;
const W_BM25 = 0.25;
const W_TITLE = 0.12;
const W_PROXIMITY = 0.08;
const PROXIMITY_SPAN = 500;
const DIVERSITY_PENALTY = 0.85;

export interface ScoreInput {
  text: string;
  name: string;
  /** 候选集内 min-max 归一后的 bm25（0–1，越大越相关） */
  bm25Norm: number;
  subterms: string[];
}

export interface ScoreResult {
  score: number;
  coverage: number;
  matchedTerms: string[];
}

/** 返回命中的原始子词（大小写不敏感） */
export function matchSubterms(textLower: string, subterms: string[]): string[] {
  return subterms.filter((term) => term.length > 0 && textLower.includes(term.toLowerCase()));
}

export function coverageOf(textLower: string, subterms: string[]): number {
  if (subterms.length === 0) return 0;
  return matchSubterms(textLower, subterms).length / subterms.length;
}

/** 子词在分块内的最小跨度；跨度越小越接近原句 */
export function proximityScore(textLower: string, matched: string[]): number {
  if (matched.length === 0) return 0;
  if (matched.length === 1) return 0.5;
  const positions = matched
    .map((term) => textLower.indexOf(term.toLowerCase()))
    .filter((index) => index >= 0)
    .sort((a, b) => a - b);
  if (positions.length < 2) return 0;
  const span = positions[positions.length - 1] - positions[0];
  return Math.max(0, 1 - span / PROXIMITY_SPAN);
}

export function scoreChunk(input: ScoreInput): ScoreResult {
  const lower = input.text.toLowerCase();
  const matchedTerms = matchSubterms(lower, input.subterms);
  const coverage = input.subterms.length > 0 ? matchedTerms.length / input.subterms.length : 0;
  const titleHit = matchSubterms(input.name.toLowerCase(), input.subterms).length > 0 ? 1 : 0;
  const proximity = proximityScore(lower, matchedTerms);
  const bm25Norm = Math.max(0, Math.min(1, input.bm25Norm));
  const score =
    W_COVERAGE * coverage + W_BM25 * bm25Norm + W_TITLE * titleHit + W_PROXIMITY * proximity;
  return { score, coverage, matchedTerms };
}

/** FTS bm25 越小越相关；min-max 归一为 0–1（全部相等时统一 1） */
export function normalizeBm25(ranks: number[]): (rank: number) => number {
  if (ranks.length === 0) return () => 0;
  let min = Number.POSITIVE_INFINITY;
  let max = Number.NEGATIVE_INFINITY;
  for (const rank of ranks) {
    if (rank < min) min = rank;
    if (rank > max) max = rank;
  }
  if (max === min) return () => 1;
  return (rank: number) => (max - rank) / (max - min);
}

export interface PackItem<T> {
  chunk: T;
  docKey: string;
  score: number;
}

/**
 * 预算打包 + 单文档限流（design D5）：
 * 按得分降序贪心装入，超过 budgetChars 跳过；同文档最多 maxPerDoc 块并施加多样性惩罚。
 * 至少返回 1 块（单个分块本身超预算时允许略超，避免空结果）。
 */
export function packBudget<T extends { text: string }>(
  items: PackItem<T>[],
  options: { topK: number; budgetChars: number; maxPerDoc: number },
): PackItem<T>[] {
  const sorted = [...items].sort((a, b) => b.score - a.score);
  const perDoc = new Map<string, number>();
  const packed: PackItem<T>[] = [];
  let chars = 0;
  for (const item of sorted) {
    if (packed.length >= options.topK) break;
    const used = perDoc.get(item.docKey) ?? 0;
    if (used >= options.maxPerDoc) continue;
    const length = item.chunk.text.length;
    if (packed.length > 0 && chars + length > options.budgetChars) continue;
    const score = item.score * Math.pow(DIVERSITY_PENALTY, used);
    packed.push({ ...item, score });
    perDoc.set(item.docKey, used + 1);
    chars += length;
  }
  return packed.sort((a, b) => b.score - a.score);
}
